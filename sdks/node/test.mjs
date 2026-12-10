import { test } from "node:test";
import assert from "node:assert/strict";
import { SandboxClient } from "./index.mjs";
test("requires an explicit private server origin without embedded credentials", () => {
  assert.throws(
    () =>
      new SandboxClient({
        baseUrl: "https://bad@example.invalid",
        projectId: "test",
        token: "k",
      }),
  );
});

test("rejects unknown environment options without issuing a request",()=>{
 const c=new SandboxClient({baseUrl:"http://127.0.0.1:1/api/v1",projectId:"p",token:"test"});
 assert.throws(()=>c.session("s").createContainer({gpu:1}),e=>e.code==="UnsupportedOption");
});
