import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from dp3_ac_probe import inspect


class Dp3AcStructureTests(unittest.TestCase):
    def test_scans_static_schema_without_source_or_values(self):
        source = """
function readProto(packet, timestamp) {
  const secret='secret-not-for-logging';
  const inputW=field(packet,3), outputW=field(packet,4);
  const plugInInfoAcInFlag=field(packet,61);
  if(cmd===254&&id===21) return {inputW,outputW};
}
"""
        report=inspect(source)
        self.assertEqual(report["fields"]["plugInInfoAcInFlag"],1)
        self.assertEqual(report["functions"][0],{"name":"readProto","arity":2,
            "public_tags":[3,4,61],"power_pair":True,"dp3_key":False,
            "display_command":True})
        rendered=json.dumps(report)
        self.assertNotIn("secret-not-for-logging",rendered)
        self.assertNotIn("timestamp",rendered)

    def test_shape_only_returns_identifiers_and_public_command_numbers(self):
        from dp3_ac_probe import decode_shape
        result=decode_shape("""function decode(data) {
          const envelope=unpack(data);
          const secret="private-value.x";
          // comment.privateValue
          if(envelope.cmd===254 && envelope.id===21) return parse(envelope.payload);
        }
        function other(){return "never.visible";}
        """)
        self.assertIn(["cmd","254"],[list(x) for x in result["display_tests"]])
        self.assertIn(("envelope","payload"),result["members"])
        rendered=json.dumps(result)
        for private in ("private-value","privateValue","never.visible"):
            self.assertNotIn(private,rendered)

    def test_link_and_token_shapes_do_not_emit_private_literals(self):
        from dp3_ac_probe import decoder_links, expression_shapes
        source="""function decode(raw) {
          const privateThing=fields(raw);
          const key="sensitive-word";
          if(privateThing!==254) return null;
          return bf(raw,1);
        }
        const privateResult=decode(payload);
        """
        links=decoder_links(source)
        self.assertEqual(links["argument"],"raw")
        self.assertIn(["privateThing","fields","raw",None],links["assignments"])
        self.assertIn(["privateResult","payload"],links["callsites"])
        shape=json.dumps(expression_shapes(source))
        self.assertIn("fields",shape)
        self.assertNotIn("privateThing",shape)
        self.assertNotIn("sensitive-word",shape)
