import AppKit

struct Palette {
  static let shell = NSColor(srgbRed: 0.05, green: 0.37, blue: 0.36, alpha: 1.0)
  static let shellDeep = NSColor(srgbRed: 0.03, green: 0.28, blue: 0.26, alpha: 1.0)
  static let sand = NSColor(srgbRed: 0.97, green: 0.93, blue: 0.86, alpha: 1.0)
  static let sandSoft = NSColor(srgbRed: 0.92, green: 0.89, blue: 0.84, alpha: 1.0)
  static let coral = NSColor(srgbRed: 0.85, green: 0.42, blue: 0.30, alpha: 1.0)
}

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let imagesDir = root.appendingPathComponent("assets/images", isDirectory: true)

func rgba(_ color: NSColor, alpha: CGFloat = 1.0) -> NSColor {
  color.withAlphaComponent(alpha)
}

func drawWaveMark(in rect: CGRect, primary: NSColor, accent: NSColor, strokeScale: CGFloat = 1.0) {
  let stroke = 54.0 * strokeScale
  let top = rect.minY + rect.height * 0.22
  let bottom = rect.maxY - rect.height * 0.2
  let height = bottom - top
  let spacing = rect.width * 0.16
  let startX = rect.midX - spacing

  for index in 0..<3 {
    let x = startX + CGFloat(index) * spacing
    let path = NSBezierPath()
    path.move(to: NSPoint(x: x, y: top))
    path.curve(
      to: NSPoint(x: x, y: top + height * 0.5),
      controlPoint1: NSPoint(x: x - rect.width * 0.12, y: top + height * 0.14),
      controlPoint2: NSPoint(x: x + rect.width * 0.12, y: top + height * 0.32)
    )
    path.curve(
      to: NSPoint(x: x, y: bottom),
      controlPoint1: NSPoint(x: x - rect.width * 0.12, y: top + height * 0.68),
      controlPoint2: NSPoint(x: x + rect.width * 0.12, y: top + height * 0.86)
    )
    path.lineWidth = stroke
    path.lineCapStyle = .round
    primary.setStroke()
    path.stroke()
  }

  let accentRadius = rect.width * 0.08
  let accentRect = CGRect(
    x: rect.midX + rect.width * 0.2 - accentRadius,
    y: rect.minY + rect.height * 0.28 - accentRadius,
    width: accentRadius * 2,
    height: accentRadius * 2
  )
  let accentPath = NSBezierPath(ovalIn: accentRect)
  accent.setFill()
  accentPath.fill()
}

func image(size: CGSize, draw: () -> Void) -> NSImage {
  let image = NSImage(size: size)
  image.lockFocus()
  draw()
  image.unlockFocus()
  return image
}

func writePNG(_ image: NSImage, to url: URL) throws {
  guard
    let tiff = image.tiffRepresentation,
    let bitmap = NSBitmapImageRep(data: tiff),
    let data = bitmap.representation(using: .png, properties: [:])
  else {
    throw NSError(domain: "asset-gen", code: 1, userInfo: [NSLocalizedDescriptionKey: "PNG encoding failed"])
  }

  try data.write(to: url)
}

func makeIcon() -> NSImage {
  image(size: CGSize(width: 1024, height: 1024)) {
    let bounds = CGRect(x: 0, y: 0, width: 1024, height: 1024)
    Palette.shell.setFill()
    bounds.fill()

    rgba(Palette.sand, alpha: 0.08).setFill()
    NSBezierPath(ovalIn: CGRect(x: -120, y: 650, width: 420, height: 420)).fill()

    rgba(Palette.coral, alpha: 0.12).setFill()
    NSBezierPath(ovalIn: CGRect(x: 700, y: 90, width: 260, height: 260)).fill()

    let badge = NSBezierPath(roundedRect: CGRect(x: 132, y: 132, width: 760, height: 760), xRadius: 210, yRadius: 210)
    rgba(Palette.shellDeep, alpha: 0.32).setFill()
    badge.fill()

    drawWaveMark(
      in: CGRect(x: 220, y: 190, width: 584, height: 644),
      primary: Palette.sand,
      accent: Palette.coral
    )
  }
}

func makeSplashMark() -> NSImage {
  image(size: CGSize(width: 1024, height: 1024)) {
    let badge = NSBezierPath(roundedRect: CGRect(x: 192, y: 192, width: 640, height: 640), xRadius: 180, yRadius: 180)
    rgba(Palette.shell, alpha: 1.0).setFill()
    badge.fill()

    rgba(Palette.sand, alpha: 0.08).setFill()
    NSBezierPath(ovalIn: CGRect(x: 150, y: 610, width: 260, height: 260)).fill()

    drawWaveMark(
      in: CGRect(x: 290, y: 250, width: 444, height: 524),
      primary: Palette.sand,
      accent: Palette.coral,
      strokeScale: 0.92
    )
  }
}

func makeAdaptiveForeground() -> NSImage {
  image(size: CGSize(width: 1024, height: 1024)) {
    drawWaveMark(
      in: CGRect(x: 220, y: 170, width: 584, height: 684),
      primary: Palette.sand,
      accent: Palette.coral
    )
  }
}

func makeMonochromeForeground() -> NSImage {
  image(size: CGSize(width: 1024, height: 1024)) {
    drawWaveMark(
      in: CGRect(x: 220, y: 170, width: 584, height: 684),
      primary: .black,
      accent: .black
    )
  }
}

func makeSolidBackground() -> NSImage {
  image(size: CGSize(width: 1024, height: 1024)) {
    Palette.shell.setFill()
    CGRect(x: 0, y: 0, width: 1024, height: 1024).fill()
  }
}

func makeFavicon(from icon: NSImage) -> NSImage {
  image(size: CGSize(width: 48, height: 48)) {
    icon.draw(in: CGRect(x: 0, y: 0, width: 48, height: 48))
  }
}

let icon = makeIcon()
let splash = makeSplashMark()
let foreground = makeAdaptiveForeground()
let mono = makeMonochromeForeground()
let background = makeSolidBackground()
let favicon = makeFavicon(from: icon)

try writePNG(icon, to: imagesDir.appendingPathComponent("icon.png"))
try writePNG(splash, to: imagesDir.appendingPathComponent("splash-icon.png"))
try writePNG(foreground, to: imagesDir.appendingPathComponent("android-icon-foreground.png"))
try writePNG(background, to: imagesDir.appendingPathComponent("android-icon-background.png"))
try writePNG(mono, to: imagesDir.appendingPathComponent("android-icon-monochrome.png"))
try writePNG(favicon, to: imagesDir.appendingPathComponent("favicon.png"))

print("Generated app branding assets in \(imagesDir.path)")
