import JSZip from "jszip";
export const mixed = '<div>BEFORE <em>MIDDLE</em> AFTER</div>';
export const gbkBody = Buffer.from("d5e2cac7d2bbb6ced6d0cec4d5fdcec4", "hex"); // 这是一段中文正文
const chapter = "navigation-history.xhtml";
export function bytes(xml, encoding = "utf8", bom = false) {
    if (encoding === "utf8") return Buffer.from((bom ? "\ufeff" : "") + xml);
    const value = Buffer.from((bom ? "\ufeff" : "") + xml, "utf16le");
    return encoding === "be" ? value.swap16() : value;
}
export async function makePublication({ encoding = "utf8", bom = false, nav = "empty", body = mixed } = {}) {
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    const put = (path, xml) => zip.file(path, bytes(xml, encoding, bom));
    put("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const navItem = nav === "none" ? "" : '<item id="toc3" href="list.xhtml" media-type="application/xhtml+xml" properties="nav"/>';
    put("OPS/book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="' + (nav === "none" ? "2.0" : "3.0") + '"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>兼容性测试</dc:title></metadata><manifest>' +
        '<item id="ch" href="' + chapter + '" media-type="application/xhtml+xml"/><item id="other" href="other.ncx" media-type="application/x-dtbncx+xml"/><item id="correct" href="book.ncx" media-type="application/x-dtbncx+xml"/>' + navItem + '</manifest><spine toc="correct"><itemref idref="ch"/></spine></package>');
    for (const [name,label] of [["other","错误目录"],["book","章节目录"]]) put("OPS/"+name+".ncx", '<ncx><navMap><navPoint><navLabel><text>'+label+'</text></navLabel><content src="'+chapter+'#intro"/></navPoint></navMap></ncx>');
    if (nav !== "none") put("OPS/list.xhtml", '<html xmlns:epub="http://www.idpf.org/2007/ops"><body>' + (nav === "valid" ? '<nav epub:type="toc"><ol><li><a href="'+chapter+'#intro">主动导航</a></li></ol></nav>' : '<nav epub:type="landmarks"><a href="'+chapter+'">地标不是目录</a></nav>') + '</body></html>');
    put("OPS/"+chapter, '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><h1 id="intro">第一章</h1>' + body + '<aside epub:type="footnote" id="note">脚注内容</aside></body></html>');
    return zip.generateAsync({type:"uint8array"});
}
