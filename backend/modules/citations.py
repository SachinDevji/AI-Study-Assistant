import re

CITATION_PATTERN = re.compile(
    r"\[([^\[\],\n]+?),\s*(?:Page|Slide|p\.?)\s*(\d+)\]",
    re.IGNORECASE,
)


def _normalize_source_key(source_name: str, page: int) -> tuple[str, int]:
    return (source_name.strip().lower(), int(page))


def verify_citations(text: str, sources: list[dict]) -> dict:
    """Verify inline [Filename, Page X] citations in generated text against retrieved sources."""
    if not text:
        return {"status": "none", "total": 0, "verified": [], "unverified": []}

    allowed = {
        _normalize_source_key(str(s.get("source", "")), int(s.get("page", 0))): s
        for s in sources
        if s.get("source") and s.get("page") is not None
    }

    verified = []
    unverified = []
    seen = set()

    for match in CITATION_PATTERN.finditer(text):
        raw_source = match.group(1).strip()
        page_num = int(match.group(2))
        key = _normalize_source_key(raw_source, page_num)
        if key in seen:
            continue
        seen.add(key)

        entry = {"citation": match.group(0), "source": raw_source, "page": page_num}
        if key in allowed:
            verified.append(entry)
        else:
            unverified.append(entry)

    total = len(verified) + len(unverified)
    if total == 0:
        status = "none"
    elif not unverified:
        status = "verified"
    elif verified:
        status = "partial"
    else:
        status = "unverified"

    return {
        "status": status,
        "total": total,
        "verified": verified,
        "unverified": unverified,
    }


def verify_item_citations(items: list[dict], sources: list[dict]) -> dict:
    """Verify citation strings attached to generated MCQs or flashcards."""
    combined = "\n".join(str(item.get("citation", "")) for item in items if item.get("citation"))
    return verify_citations(combined, sources)
