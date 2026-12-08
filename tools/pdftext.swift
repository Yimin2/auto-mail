// PDF 글자 뽑기·쪽 그림 만들기 (macOS PDFKit) — lib/extract.mjs 가 처음 쓸 때 data/bin/pdftext 로 컴파일한다
//   pdftext text <파일> <최대쪽>          → 첫 줄 "PAGES n", 다음부터 "## N쪽" 글자. 암호면 종료 코드 3
//   pdftext images <파일> <최대쪽> <폴더> <이름> → 앞쪽들을 PNG 로 저장(글자가 없는 스캔 PDF 용), 저장한 경로를 한 줄씩 출력
import AppKit
import PDFKit

let a = CommandLine.arguments
guard a.count >= 4, let doc = PDFDocument(url: URL(fileURLWithPath: a[2])) else { FileHandle.standardError.write("OPEN_FAIL\n".data(using: .utf8)!); exit(2) }
if doc.isLocked { print("LOCKED"); exit(3) }
let maxPages = min(doc.pageCount, Int(a[3]) ?? 40)
if a[1] == "text" {
  print("PAGES \(doc.pageCount)")
  for i in 0..<maxPages { if let p = doc.page(at: i) { print("## \(i + 1)쪽"); print(p.string ?? ""); print("") } }
} else if a[1] == "images", a.count >= 6 {
  for i in 0..<maxPages {
    guard let p = doc.page(at: i) else { continue }
    let box = p.bounds(for: .mediaBox), scale = 1400 / max(box.width, 1)
    let img = p.thumbnail(of: NSSize(width: box.width * scale, height: box.height * scale), for: .mediaBox)
    guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) else { continue }
    let out = "\(a[4])/\(a[5])_p\(i + 1).png"
    if (try? png.write(to: URL(fileURLWithPath: out))) != nil { print(out) }
  }
}
