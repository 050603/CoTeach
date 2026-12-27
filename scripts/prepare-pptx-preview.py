"""Prepare a private Impress input inside the offline conversion sandbox."""
import os
import re
import shutil
import sys
from xml.parsers import expat
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
}
SP = "{" + NS["p"] + "}sp"
BR = "{" + NS["a"] + "}br"
RPR = "{" + NS["a"] + "}rPr"
MIB = 1024 * 1024


def index_slide(data):
    """Keep byte offsets so edits preserve namespace prefixes and extension markup."""
    parser = expat.ParserCreate(namespace_separator="}")
    tree = ET.TreeBuilder()
    positions = {}
    depth = 0

    def start(tag, attrs):
        nonlocal depth
        depth += 1
        if depth > 100:
            raise ValueError("deep slide XML")
        node = tree.start("{" + tag if "}" in tag else tag, attrs)
        positions[node] = parser.CurrentByteIndex

    def end(tag):
        nonlocal depth
        depth -= 1
        tree.end("{" + tag if "}" in tag else tag)

    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = tree.data
    parser.Parse(data, True)
    return tree.close(), positions


# WPS and other exporters can store a line break inside the text run. Impress
# can lay out the first line at the left inset even in a centred paragraph.
NEWLINE = re.compile(rb"(?:\r|&#(?:0*13|x0*[dD]);)(?:\n|&#(?:0*10|x0*[aA]);)?|\n|&#(?:0*10|x0*[aA]);")


def split_runs(body, data, positions):
    for run in body.findall("a:p/a:r", NS):
        text = run.find("a:t", NS)
        if text is None or not re.search(r"[\r\n]", text.text or ""):
            continue
        start, at = positions[run], positions[text]
        # Reopen the same run (including its font, language and links). Do
        # not copy arbitrary subtrees or expand a pathological number of runs.
        prefix = re.match(rb"<([\w.-]+:)?r\s*>", data[start:start + 128])
        opening = re.match(rb'<([\w.-]+:)?t(?:\s+xml:space=["\']preserve["\'])?\s*>', data[at:at + 128])
        if not prefix or not opening or at - start > 8192:
            continue
        begin = at + opening.end()
        end = data.find(b"<", begin)
        close = b"</" + (opening[1] or b"") + b"t></" + (prefix[1] or b"") + b"r>"
        separator = close + b'<br xmlns="' + NS["a"].encode() + b'"/>' + data[start:begin]
        for match in NEWLINE.finditer(data, begin, end):
            yield match.start(), match.end(), separator


def fit_centered_title(shape, body, props, box, page_width, em):
    """Keep the original text centre when a box extends past a slide edge."""
    offset = box.find("a:off", NS)
    paragraphs = body.findall("a:p", NS)
    if (offset is None or not page_width or not em or len(paragraphs) != 1
            or int(box.get("rot", 0)) or props.get("numCol", "1") != "1"
            or shape.find("p:spPr/a:prstGeom[@prst='rect']", NS) is None):
        return
    para = paragraphs[0]
    style = para.find("a:pPr", NS)
    level = int(style.get("lvl", 0)) if style is not None else 0
    inherited = body.find(f"a:lstStyle/a:lvl{level + 1}pPr", NS)
    align = style.get("algn") if style is not None else None
    if (align or (inherited.get("algn") if inherited is not None else None)) != "ctr":
        return
    extent = box.find("a:ext", NS)
    x = int(offset.get("x", 0))
    width, height = int(extent.get("cx")), int(extent.get("cy"))
    left = x + int(props.get("lIns", 91440))
    right = x + width - int(props.get("rIns", 91440))
    if left >= 0 and right <= page_width:
        return

    # Symmetric padding clips neither end of a centred line. Let Impress
    # measure the actual embedded/substituted font, with half an em to spare.
    pad = max(-left, right - page_width) + em // 2
    available = right - left - 2 * pad
    lines = "".join("\n" if part.tag == BR else part.findtext("a:t", "", NS)
                    for part in para).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    # Short labels fit without intervention. Avoid forcing paragraph-length
    # content into a single line if it already relies on automatic wrapping.
    longest = max(len(line) * em - line.count(" ") * em // 2 for line in lines)
    if available < 2 * em or longest < available or longest > 2 * (right - left):
        return
    changes = {"lIns": left - x + pad, "rIns": x + width - right + pad, "wrap": "square"}
    # A final empty line still consumes a full line advance. When a bottom
    # anchor already lets it extend upward, keep that space during auto-fit.
    spacing = para.find("a:pPr/a:lnSpc/a:spcPts", NS)
    anchor = props.get("anchor", "t")
    top, bottom = int(props.get("tIns", 45720)), int(props.get("bIns", 45720))
    if anchor == "b" and spacing is not None:
        needed = len(lines) * int(spacing.get("val")) * 127
        if -int(offset.get("y", 0)) <= height - bottom - needed < top:
            changes["tIns"] = height - bottom - needed
    elif len(lines) > 1 and para.find("a:pPr/a:lnSpc", NS) is None:
        # Impress may use spare height for an extra wrapped line before
        # trying auto-fit. Reserve the explicit lines plus normal leading, keeping
        # the existing vertical anchor and letting Office measure the glyphs.
        extra = height - top - bottom - len(lines) * em * 7 // 5
        if extra > 0 and anchor in ("t", "ctr", "b"):
            before = {"t": 0, "ctr": extra // 2, "b": extra}[anchor]
            changes.update(tIns=top + before, bIns=bottom + extra - before)
    return changes


def replace_insets(data, at, changes):
    end = data.index(b">", at, at + 2048)
    tag = data[at:end].removesuffix(b"/")
    for key, value in changes.items():
        attr = key.encode()
        tag = re.sub(rb"\s+" + attr + rb'''\s*=\s*(?:"[^"]*"|'[^']*')''', b"", tag)
        tag += b" " + attr + b'="' + str(value).encode() + b'"'
    return at, end, tag


def fit_text_boxes(data, fallback, page_width):
    if b"<!" in data or b"\0" in data:
        return data
    root, positions = index_slide(data)
    top_level = set(root.findall("p:cSld/p:spTree/p:sp", NS))
    edits = []
    budget = MIB
    for shape in root.iter(SP):
        body = shape.find("p:txBody", NS)
        props = shape.find("p:txBody/a:bodyPr", NS)
        if props is None or props.get("vert", "horz") != "horz" or int(props.get("rot", 0)):
            continue
        for edit in split_runs(body, data, positions):
            budget -= len(edit[2])
            if budget < 0:
                return data
            edits.append(edit)

        largest = 0
        for para in body.findall("a:p", NS):
            size = max((int(r.get("sz", 0)) for r in para.iter(RPR)), default=0)
            largest = max(largest, size)
            spacing = para.find("a:pPr/a:lnSpc/a:spcPts", NS)
            if fallback and spacing is not None and size > int(spacing.get("val", 0)):
                at = positions[spacing]
                match = re.match(rb'<[\w:.-]+\s+val="([0-9]+)"\s*/>', data[at:at + 128])
                if match:
                    edits.append((at + match.start(1), at + match.end(1), str(size).encode()))

        # A tiny placeholder is not a reliable saved extent (1/100 pt = 127 EMUs).
        box = shape.find("p:spPr/a:xfrm", NS)
        extent = shape.find("p:spPr/a:xfrm/a:ext", NS)
        if extent is None or min(int(extent.get(k, 0)) for k in ("cx", "cy")) < max(1, largest * 127):
            continue
        if props.find("a:normAutofit", NS) is not None:
            continue  # Retain any author-supplied scaling and line reduction.
        insets = (fit_centered_title(shape, body, props, box, page_width, largest * 127)
                  if shape in top_level else None)
        fit = props.find("a:spAutoFit", NS)
        if fit is None:
            if not insets:
                continue
            fit = props.find("a:noAutofit", NS)
        if fit is None:
            # No sizing instruction. Insert one only into an empty bodyPr.
            at = positions[props]
            tag = re.match(rb"<([\w.-]+:)?bodyPr\b[^>]{0,2048}>", data[at:at + 2112])
            if not tag:
                continue
            prefix = tag[1] or b""
            _, end, opening = replace_insets(data, at, insets)
            sizing = b"<" + prefix + b"normAutofit/>"
            if tag[0].endswith(b"/>"):
                opening += b">" + sizing + b"</" + prefix + b"bodyPr>"
            elif len(props) == 0:
                opening += b">" + sizing
            else:
                continue
            edits.append((at, end + 1, opening))
            continue
        at = positions[fit]
        match = re.match(rb"<([\w.-]+:)?(?:spAutoFit|noAutofit)\s*/>", data[at:at + 128])
        if match:
            if insets:
                edits.append(replace_insets(data, positions[props], insets))
            edits.append((at, at + match.end(), b"<" + (match[1] or b"") + b"normAutofit/>"))

    parts = []
    last = 0
    for begin, end, replacement in sorted(edits):
        parts.extend((data[last:begin], replacement))
        last = end
    if not edits:
        return data
    updated = b"".join([*parts, data[last:]])
    # Reject malformed edits rather than passing a broken copy to Office.
    expat.ParserCreate(namespace_separator=" ").Parse(updated, True)
    return updated


def slide_width(archive):
    try:
        entry = archive.getinfo("ppt/presentation.xml")
        if entry.file_size <= 4 * MIB:
            data = archive.read(entry)
            if b"<!" not in data and b"\0" not in data:
                size = ET.fromstring(data).find("p:sldSz", NS)
                if size is not None:
                    return int(size.get("cx", 0))
    except (KeyError, ET.ParseError, ValueError):
        pass
    return 0


def prepare(source, output, fallback):
    with ZipFile(source) as archive:
        entries = archive.infolist()
        if len(entries) > 8192 or sum(item.file_size for item in entries) > 512 * MIB:
            return
        page_width = slide_width(archive)
        names = set()
        changes = {}
        repair = False
        xml_bytes = 0
        for entry in entries:
            name = entry.filename
            if "\\" in name:
                # Some Windows exporters mix separators in empty directory
                # records. Never reinterpret a file path or resolve collisions.
                if not entry.is_dir() or entry.file_size or entry.compress_size or entry.extra:
                    return
                repair = True
                name = name.replace("\\", "/")
            if (name in names or name.startswith("/") or ":" in name or entry.orig_filename != entry.filename
                    or any(part in {".", ".."} for part in name.split("/"))
                    or entry.flag_bits & 1 or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or entry.file_size > 100 * MIB or (entry.external_attr >> 16) & 0o170000 == 0o120000):
                return
            names.add(name)
            is_slide = re.fullmatch(r"ppt/slides/slide[0-9]+\.xml", name)
            if not is_slide and not (fallback and name == "ppt/presentation.xml"):
                continue
            xml_bytes += entry.file_size
            if entry.file_size > 4 * MIB or xml_bytes > 32 * MIB:
                return
            data = archive.read(entry)
            if is_slide:
                updated = fit_text_boxes(data, fallback, page_width)
            else:
                # Retry a crashed importer without asking it to load embedded
                # font binaries. Keep all original font names and style runs.
                begin = data.find(b"<p:embeddedFontLst>")
                closing = b"</p:embeddedFontLst>"
                end = data.find(closing, begin)
                if begin < 0 or end < 0:
                    return
                updated = data[:begin] + data[end + len(closing):]
            if updated != data:
                changes[name] = updated

        if not repair and not changes:
            return
        with ZipFile(output, "x", ZIP_DEFLATED, compresslevel=1) as result:
            for item in entries:
                # No archive path ever becomes a filesystem path. Opening also
                # checks that the local and central directory names agree.
                with archive.open(item) as stream:
                    if item.is_dir():
                        continue
                    with result.open(item.filename, "w") as dest:
                        if item.filename in changes:
                            dest.write(changes[item.filename])
                        else:
                            shutil.copyfileobj(stream, dest, 128 * 1024)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        prepare("/tmp/source.pptx", "/out/preview.pptx", "--fallback" in sys.argv)
    except (BadZipFile, ValueError, OSError, expat.ExpatError):
        sys.exit(1)
