// Writes build/Nidus.icon/Assets/*.svg (clean, boolean-unioned single-contour
// cube vectors for macOS 26 / iOS 26 Liquid Glass) and renders the flat PNGs:
//   - apps/desktop/scripts/icon-source.png
//   - apps/mobile/assets/icon.png
//   - apps/mobile/assets/splash-mark.png (360x360 rounded tile with alpha)
//
// Using CGPath.union removes all internal overlapping edges where the inner Y
// meets the outer hexagon so Liquid Glass draws one clean specular rim instead
// of double/triple outlines.
// Run from apps/desktop: xcrun swift scripts/make-icon-layers.swift
import AppKit
import CoreGraphics
import Foundation

let desktopDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
let appsDir = desktopDir.deletingLastPathComponent()
let iconAssets = desktopDir.appending(path: "build/Nidus.icon/Assets")

// Cube geometry from suite-app-switcher.tsx (24x24 viewBox) scaled onto 1024x1024.
let scale: CGFloat = 31
let offset: CGFloat = (1024 - 24 * scale) / 2 // 140
let strokeWidth: CGFloat = 1.75

func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    CGPoint(x: offset + x * scale, y: offset + y * scale)
}

func svgPath(_ path: CGPath) -> String {
    var d = ""
    func f(_ v: CGFloat) -> String { String(format: "%.2f", v) }
    path.applyWithBlock { element in
        let e = element.pointee, pts = e.points
        switch e.type {
        case .moveToPoint: d += "M\(f(pts[0].x)) \(f(pts[0].y))"
        case .addLineToPoint: d += "L\(f(pts[0].x)) \(f(pts[0].y))"
        case .addQuadCurveToPoint: d += "Q\(f(pts[0].x)) \(f(pts[0].y)) \(f(pts[1].x)) \(f(pts[1].y))"
        case .addCurveToPoint: d += "C\(f(pts[0].x)) \(f(pts[0].y)) \(f(pts[1].x)) \(f(pts[1].y)) \(f(pts[2].x)) \(f(pts[2].y))"
        case .closeSubpath: d += "Z"
        @unknown default: break
        }
    }
    return d
}

func makeOuterHex() -> CGPath {
    let p = CGMutablePath()
    p.move(to: pt(12, 3.25))
    p.addLine(to: pt(4.25, 7.5))
    p.addLine(to: pt(4.25, 16.5))
    p.addLine(to: pt(12, 20.75))
    p.addLine(to: pt(19.75, 16.5))
    p.addLine(to: pt(19.75, 7.5))
    p.closeSubpath()
    return p
}

func makeInnerV() -> CGPath {
    let p = CGMutablePath()
    p.move(to: pt(4.25, 7.5))
    p.addLine(to: pt(12, 11.75))
    p.addLine(to: pt(19.75, 7.5))
    return p
}

func makeInnerStem() -> CGPath {
    let p = CGMutablePath()
    p.move(to: pt(12, 11.75))
    p.addLine(to: pt(12, 20.75))
    return p
}

func outline(_ path: CGPath) -> CGPath {
    path.copy(strokingWithWidth: strokeWidth * scale, lineCap: .round, lineJoin: .round, miterLimit: 4)
}

func writeSvg(_ name: String, path: CGPath, color: String, opacity: Double = 1.0) {
    let op = opacity < 1 ? " fill-opacity=\"\(String(format: "%.2f", opacity))\"" : ""
    let svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 1024 1024\">\n  <path d=\"\(svgPath(path))\" fill=\"\(color)\"\(op) fill-rule=\"evenodd\"/>\n</svg>\n"
    try! svg.write(to: iconAssets.appending(path: name), atomically: true, encoding: .utf8)
}

let hex = makeOuterHex()
let hexOutline = outline(hex)
let innerVOutline = outline(makeInnerV())
let innerStemOutline = outline(makeInnerStem())

// Single unified closed path with zero overlapping internal stroke seams.
let unifiedCube = hexOutline
    .union(innerVOutline, using: .winding)
    .union(innerStemOutline, using: .winding)

// Non-overlapping inner diamond faces (strictly inside the stroke, zero edge overlap).
let innerFaces = hex.subtracting(unifiedCube, using: .winding)

// 1. Write Icon Composer SVG layers for macOS & iOS (.icon -> Assets.car / .icns).
try! FileManager.default.createDirectory(at: iconAssets, withIntermediateDirectories: true)
for legacy in ["egg.svg", "inner.svg", "nest.svg", "roof.svg", "cube-fill.svg", "cube-stroke.svg"] {
    try? FileManager.default.removeItem(at: iconAssets.appending(path: legacy))
}
writeSvg("cube-dark.svg", path: unifiedCube, color: "#18181b")
writeSvg("cube-faces-dark.svg", path: innerFaces, color: "#18181b", opacity: 0.16)
writeSvg("cube-amber.svg", path: unifiedCube, color: "#fbbf24")
writeSvg("cube-light.svg", path: unifiedCube, color: "#ffffff")
print("Wrote \(iconAssets.path)")

// 2. Render 1024x1024 opaque full-bleed amber->orange gradient + cube PNG.
func drawCubeIcon(size: Int, cornerRadius: CGFloat?) -> CGImage {
    let s = CGFloat(size)
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let bitmapInfo = cornerRadius == nil
        ? CGImageAlphaInfo.noneSkipLast.rawValue
        : CGImageAlphaInfo.premultipliedLast.rawValue
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: bitmapInfo)!
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    if let r = cornerRadius {
        ctx.addPath(CGPath(roundedRect: CGRect(x: 0, y: 0, width: s, height: s), cornerWidth: r, cornerHeight: r, transform: nil))
        ctx.clip()
    }

    // Diagonal 135deg linear gradient: top-left #fbbf24 -> bottom-right #f97316.
    let amber = CGColor(srgbRed: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0, alpha: 1)
    let orange = CGColor(srgbRed: 249.0 / 255.0, green: 115.0 / 255.0, blue: 22.0 / 255.0, alpha: 1)
    let gradient = CGGradient(colorsSpace: space, colors: [amber, orange] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(gradient, start: CGPoint(x: 0, y: s), end: CGPoint(x: s, y: 0), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])

    ctx.translateBy(x: 0, y: s)
    ctx.scaleBy(x: s / 1024.0, y: -s / 1024.0)

    let inkFill = CGColor(srgbRed: 24.0 / 255.0, green: 24.0 / 255.0, blue: 27.0 / 255.0, alpha: 0.16)
    let inkStroke = CGColor(srgbRed: 24.0 / 255.0, green: 24.0 / 255.0, blue: 27.0 / 255.0, alpha: 1.0)

    ctx.setFillColor(inkFill)
    ctx.addPath(innerFaces)
    ctx.fillPath(using: .evenOdd)

    ctx.setFillColor(inkStroke)
    ctx.addPath(unifiedCube)
    ctx.fillPath(using: .evenOdd)

    return ctx.makeImage()!
}

func savePng(_ image: CGImage, to url: URL) {
    let rep = NSBitmapImageRep(cgImage: image)
    try! rep.representation(using: .png, properties: [:])!.write(to: url)
    print("Wrote \(url.path)")
}

let square1024 = drawCubeIcon(size: 1024, cornerRadius: nil)
savePng(square1024, to: desktopDir.appending(path: "scripts/icon-source.png"))
savePng(square1024, to: appsDir.appending(path: "mobile/assets/icon.png"))
savePng(square1024, to: appsDir.appending(path: "mobile/ios/Nidus/Images.xcassets/AppIcon.appiconset/App-Icon-1024x1024@1x.png"))

let splash360 = drawCubeIcon(size: 360, cornerRadius: 82)
savePng(splash360, to: appsDir.appending(path: "mobile/assets/splash-mark.png"))
