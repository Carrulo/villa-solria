// Villa Solria WhatsApp — abrir PDFs recebidos sem sair do Mac mini (OS ticket #34). Cópia do pdf.swift do WhatsApp pessoal; compilado por anexos.mjs para bin/pdf.
//   pdf texto <ficheiro>                 → texto de todas as páginas (stdout)
//   pdf imagens <ficheiro> <pasta> <n>   → primeiras n páginas em PNG (p1.png, p2.png…)
import Foundation
import PDFKit
import AppKit

let a = CommandLine.arguments
guard a.count >= 3, let doc = PDFDocument(url: URL(fileURLWithPath: a[2])) else {
  FileHandle.standardError.write("uso: pdf texto|imagens <ficheiro> [pasta n]\n".data(using: .utf8)!)
  exit(2)
}
if a[1] == "texto" {
  var partes: [String] = []
  for i in 0..<doc.pageCount { partes.append(doc.page(at: i)?.string ?? "") }
  print(partes.joined(separator: "\n\n— página —\n\n"))
} else if a[1] == "imagens", a.count >= 5, let n = Int(a[4]) {
  for i in 0..<min(n, doc.pageCount) {
    guard let p = doc.page(at: i) else { continue }
    let caixa = p.bounds(for: .mediaBox)
    let escala = 1600.0 / max(caixa.width, caixa.height)
    let img = p.thumbnail(of: NSSize(width: caixa.width * escala, height: caixa.height * escala), for: .mediaBox)
    guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
          let png = rep.representation(using: .png, properties: [:]) else { continue }
    try? png.write(to: URL(fileURLWithPath: a[3]).appendingPathComponent("p\(i + 1).png"))
  }
} else {
  exit(2)
}
