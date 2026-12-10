use std::{io::{Read,Write},net::{TcpListener,TcpStream},time::Duration};
fn serve(mut socket:TcpStream){
    let _=socket.set_read_timeout(Some(Duration::from_secs(5)));
    let mut request=Vec::new();let mut buf=[0u8;8192];let header_end;
    loop {let Ok(n)=socket.read(&mut buf)else{return};if n==0{return};request.extend_from_slice(&buf[..n]);if request.len()>65536{return}if let Some(end)=request.windows(4).position(|v|v==b"\r\n\r\n"){header_end=end+4;break}}
    let headers=String::from_utf8_lossy(&request[..header_end]).into_owned();
    let target=headers.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("/");
    if target.starts_with("/ws") {websocket(socket,&headers);return}
    if target.starts_with("/sse") {
      let _=socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
      for i in 0..5 {let frame=format!("data: event-{i}\n\n");let _=socket.write_all(format!("{:x}\r\n{frame}\r\n",frame.len()).as_bytes());let _=socket.flush();std::thread::sleep(Duration::from_millis(250));}let _=socket.write_all(b"0\r\n\r\n");return;
    }
    let length=headers.lines().find_map(|l|l.to_ascii_lowercase().strip_prefix("content-length:").and_then(|v|v.trim().parse::<usize>().ok())).unwrap_or(0);
    while request.len()<header_end+length {let Ok(n)=socket.read(&mut buf)else{return};if n==0{return}request.extend_from_slice(&buf[..n]);if request.len()>5*1024*1024{return}}
    let target=headers.lines().next().unwrap_or("").split_whitespace().nth(1).unwrap_or("/");
    let(status,content_type,body)=match target.split('?').next().unwrap_or("/"){
        "/echo"=>("200 OK","application/octet-stream",request[header_end..header_end+length].to_vec()),
        "/headers"=>("200 OK","text/plain",headers.as_bytes().to_vec()),
        "/html"=>("200 OK","text/html",b"<script>window.pwned=true</script>".to_vec()),
        "/large"=>("200 OK","application/octet-stream",vec![0x82;2*1024*1024]),
        "/stream-large"=>("200 OK","application/octet-stream",vec![0x83;10*1024*1024]),
        "/missing"=>("404 Not Found","text/plain",b"missing".to_vec()),
        "/slow"=>{std::thread::sleep(Duration::from_secs(2));("200 OK","text/plain",b"slow".to_vec())},
        _=>("200 OK","text/plain",b"harness-ok".to_vec()),
    };
    let response=format!("HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nSet-Cookie: asb_console=evil; Path=/\r\n\r\n",body.len());
    let _=socket.write_all(response.as_bytes());let _=socket.write_all(&body);
}
fn main(){let port=std::env::args().nth(1).unwrap_or("8080".into());let listener=TcpListener::bind(format!("127.0.0.1:{port}")).unwrap();println!("service ready");for socket in listener.incoming().flatten(){std::thread::spawn(move||serve(socket));}}
fn sha1(data:&[u8])->[u8;20]{
 let mut bytes=data.to_vec();let bits=(bytes.len()as u64)*8;bytes.push(128);while bytes.len()%64!=56{bytes.push(0)}bytes.extend(bits.to_be_bytes());let mut h=[0x67452301u32,0xefcdab89,0x98badcfe,0x10325476,0xc3d2e1f0];
 for block in bytes.chunks(64){let mut w=[0u32;80];for i in 0..16{w[i]=u32::from_be_bytes(block[i*4..i*4+4].try_into().unwrap())}for i in 16..80{w[i]=(w[i-3]^w[i-8]^w[i-14]^w[i-16]).rotate_left(1)}let(mut a,mut b,mut c,mut d,mut e)=(h[0],h[1],h[2],h[3],h[4]);for(i,x)in w.into_iter().enumerate(){let(f,k)=match i{0..=19=>((b&c)|(!b&d),0x5a827999u32),20..=39=>(b^c^d,0x6ed9eba1),40..=59=>((b&c)|(b&d)|(c&d),0x8f1bbcdc),_=>(b^c^d,0xca62c1d6)};let t=a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(x);e=d;d=c;c=b.rotate_left(30);b=a;a=t;}for(i,v)in[a,b,c,d,e].into_iter().enumerate(){h[i]=h[i].wrapping_add(v)}}let mut out=[0;20];for(i,v)in h.into_iter().enumerate(){out[i*4..i*4+4].copy_from_slice(&v.to_be_bytes())}out
}
fn b64(data:&[u8])->String{let alphabet=b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";let mut out=String::new();for chunk in data.chunks(3){let n=((chunk[0]as u32)<<16)|((chunk.get(1).copied().unwrap_or(0)as u32)<<8)|chunk.get(2).copied().unwrap_or(0)as u32;for i in 0..4{out.push(if i>chunk.len(){'='}else{alphabet[((n>>(18-i*6))&63)as usize]as char});}}out}
fn websocket(mut socket:TcpStream,headers:&str){
 let Some(key)=headers.lines().find_map(|l|l.split_once(':').filter(|(k,_)|k.eq_ignore_ascii_case("sec-websocket-key")).map(|(_,v)|v.trim()))else{return};let accept=b64(&sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()));let _=socket.write_all(format!("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: {accept}\r\n\r\n").as_bytes());
 loop{let mut head=[0;2];if socket.read_exact(&mut head).is_err(){return}let mut n=(head[1]&127)as u64;if n==126{let mut b=[0;2];if socket.read_exact(&mut b).is_err(){return}n=u16::from_be_bytes(b)as u64;}else if n==127{let mut b=[0;8];if socket.read_exact(&mut b).is_err(){return}n=u64::from_be_bytes(b)}if n>262144{return}let mut mask=[0;4];if head[1]&128!=0&&socket.read_exact(&mut mask).is_err(){return}let mut payload=vec![0;n as usize];if socket.read_exact(&mut payload).is_err(){return}if head[1]&128!=0{for(i,b)in payload.iter_mut().enumerate(){*b^=mask[i%4]}}let op=head[0]&15;let op=if op==9{10}else{op};let mut out=vec![128|op];if n<126{out.push(n as u8)}else if n<=65535{out.push(126);out.extend((n as u16).to_be_bytes());}else{out.push(127);out.extend(n.to_be_bytes());}out.extend(payload);if socket.write_all(&out).is_err()||op==8{return}}
}
