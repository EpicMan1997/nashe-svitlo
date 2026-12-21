"""Inspect only decoder structure for the DELTA Pro 3 AC input evidence.

No private source, device identifiers, payloads, credentials or values are
logged. The exact field numbers are public DisplayPropertyUpload schema.
"""
import re

FIELDS = (
    "flowInfoAcIn", "flow_info_ac_in", "plugInInfoAcInFlag",
    "plug_in_info_ac_in_flag", "plugInInfoAcInFeq", "plug_in_info_ac_in_feq",
    "plugInInfoAcChargerFlag", "plug_in_info_ac_charger_flag",
)
PUBLIC_TAGS = (3, 4, 47, 54, 61, 62, 202)


def inspect(source):
    functions = []
    pattern = re.compile(r"\bfunction\s+([a-zA-Z_$][\w$]*)\s*\(([^(){}\n]{0,160})\)")
    for match in pattern.finditer(source):
        name, args = match.groups()
        # Only implementation identifiers and arity, not argument names or
        # defaults. Classify the nearby block using fixed public tags.
        tail = source[match.end():]
        stop = pattern.search(tail)
        block = tail[:stop.start()] if stop else tail
        block = block[:12000]
        if not (re.search(r"proto|json|read|decode|parse|packet|telemetry|display|dp3|message", name, re.I)
                or ("inputW" in block and "outputW" in block)):
            continue
        tags = [number for number in PUBLIC_TAGS
                if re.search(r"(?<!\d)"+str(number)+r"(?!\d)", block)]
        functions.append({
            "name":name, "arity":0 if not args.strip() else args.count(",")+1,
            "public_tags":tags,
            "power_pair": "inputW" in block and "outputW" in block,
            "dp3_key": "dacha:dp3" in block,
            "display_command": bool(re.search(r"(?<!\d)254(?!\d)",block) and
                                    re.search(r"(?<!\d)21(?!\d)",block)),
        })
    # Fixed names only, no values or source excerpts.
    return {"fields": {field:source.count(field) for field in FIELDS},
            "functions":functions[:30]}
