import asyncio,unittest
from agentsandbox import SandboxClient
from agentsandbox.filesystem import workspace_path

class SurfaceTest(unittest.TestCase):
 def test_unsupported_options_fail_before_transport(self):
  client=SandboxClient(base_url='http://127.0.0.1:1/api/v1',project_id='test',token='test')
  with self.assertRaisesRegex(ValueError,'Unsupported sandbox options'):
   asyncio.run(client.session('s').create_container(gpu=1))
  asyncio.run(client.close())
 def test_workspace_paths_and_escape(self):
  self.assertEqual(workspace_path('/workspace/src/模型.py'),'src/模型.py')
  self.assertEqual(workspace_path(r'C:\workspace\src\app.py'),'src/app.py')
  for path in ['../secret','/etc/passwd','src/../../secret','a//b','C:/outside']:
   with self.subTest(path=path),self.assertRaises(ValueError):workspace_path(path)
