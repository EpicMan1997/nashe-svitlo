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

def decode_shape(source):
    """Describe data flow, never emit literals or complete statements."""
    match = re.search(r"\bfunction\s+decode\s*\(([^(){}]{0,100})\)\s*\{",source)
    if not match:
        return {"present":False}
    tail = source[match.end():]
    end = re.search(r"\b(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(",tail)
    block = (tail[:end.start()] if end else tail)[:12000]
    identifier = r"[A-Za-z_$][A-Za-z0-9_$]{0,50}"
    literals = re.compile(r"""'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`""")
    clean = re.sub(r"/\*.*?\*/|//[^\n]*","",literals.sub("STRING",block),flags=re.S)
    calls = re.findall(r"\b("+identifier+r")\s*\(",clean)
    return {
        "present":True,
        "argument_count":len(match.group(1).split(",")),
        "calls":sorted(set(calls))[:50],
        "members":sorted(set(re.findall(r"\b("+identifier+r")\.("+identifier+r")\b",clean)))[:80],
        "display_tests":re.findall(r"\b("+identifier+r")\s*={2,3}\s*(254|21)\b",clean)[:20],
        "declarations":re.findall(r"\b(?:let|const|var)\s+("+identifier+r")\s*=",clean)[:50],
        "call_sites":len(re.findall(r"\bdecode\(",source))-1,
    }


def decoder_links(source):
    """Report only identifier links and public protocol tag positions."""
    pattern=r"\bfunction\s+decode\s*\(([^(){}]{0,100})\)\s*\{"
    m=re.search(pattern,source)
    if not m:
        return {}
    # Remove string literals and comments before finding any identifiers.
    token=re.compile(r"""'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|/\*.*?\*/|//[^\n]*""",re.S)
    block=token.sub("STRING",source[m.end():])
    depth=1
    for i,char in enumerate(block):
        if char=="{":depth+=1
        elif char=="}":depth-=1
        if depth==0:break
    block=block[:i]
    ident=r"[A-Za-z_$][A-Za-z0-9_$]{0,40}"
    number=r"(?:[0-9]|[12][0-9]|3[0-2]|47|54|61|62|202|254)"
    rhs=rf"{ident}(?:\.{ident})?"
    links=[]
    for match in re.finditer(rf"\b({ident})\s*=\s*({rhs})\s*\(\s*({ident}|{number})(?:\s*,\s*({ident}|{number}))?\s*\)",block):
        links.append(list(match.groups()))
    comparisons=[list(x) for x in re.findall(rf"\b({rhs})\s*([!=]==?)\s*({number})\b",block)]
    callsites=[list(x) for x in re.findall(rf"\b({ident})\s*=\s*decode\s*\(\s*({rhs})\s*\)",token.sub("STRING",source))]
    return {"argument":m.group(1).strip() if re.fullmatch(ident,m.group(1).strip()) else None,
            "assignments":links[:40],"comparisons":comparisons[:20],"callsites":callsites[:10],
            "known_station_anchor":source.count("const rec=results[d.key]")}

def expression_shapes(source):
    """Return token shapes around public protocol helpers, not source/literals."""
    # Strip literals and comments from the whole module first. Only known
    # names, public protocol tag values, and operator categories survive.
    clean=re.sub(r"""'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|/\*.*?\*/|//[^\n]*""",
                 " STRING ",source,flags=re.S)
    allowed={"decode","fields","bf","vf","raw","p","h","e","f","get","d","key",
             "result","results","rec","spec","recognized","const","let","for","of",
             "if","return","null","true","false","Map","Uint8Array","from","map",
             "payload","telemetry","cmd","id","src","candidates","atob","STRING",
             "254","21","1","2","3","4","5","6","7","8","9","10","11","12","17","18"}
    tokens=re.findall(r"[A-Za-z_$][A-Za-z0-9_$]*|[0-9]+|===|!==|=>|\?\.|\?\?|[.(){};,=:\[\]?]",clean)
    def shape(token):
        if token in allowed or re.fullmatch(r"===|!==|=>|\?\.|\?\?|[.(){};,=:\[\]?]",token):
            return token
        return "N" if token.isdecimal() else "ID"
    rows=[]
    for i in range(len(tokens)-1):
        if tokens[i] in ("decode","fields","bf","vf") and tokens[i+1]=="(":
            rows.append([shape(x) for x in tokens[max(0,i-7):i+17]])
    return rows[:45]
