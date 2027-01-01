import Foundation
import FoundationModels
import PDFKit
#if canImport(UIKit)
import UIKit
#else
import AppKit
import ImageIO
#endif
import Vision

// Reads an invoice on the device: the text comes from the PDF itself (or Vision OCR for scans and photos), and
// Apple's on-device model (Foundation Models) pulls out the vendor, totals and line items. The file is never sent
// anywhere to be read; only the result goes to Nidus, where it waits for review like a cloud read.

/// What the reader returns. Matches `invoiceImport:saveDeviceRead` (amounts in major units, date as yyyy-mm-dd).
nonisolated struct DeviceInvoiceRead: Encodable, Sendable {
    nonisolated struct Line: Encodable, Sendable {
        var description: String
        var kind: String
        var quantity: Double
        var unitPrice: Double?
        var lineTotal: Double?
        var manufacturer: String?
        var model: String?
        var partNumber: String?
        var serialNumbers: [String]
        var categoryName: String?

        // Convex wants `null`, not a missing key, for these fields.
        func encode(to encoder: Encoder) throws {
            enum K: String, CodingKey { case description, kind, quantity, unitPrice, lineTotal, manufacturer, model, partNumber, serialNumbers, categoryName }
            var c = encoder.container(keyedBy: K.self)
            try c.encode(description, forKey: .description)
            try c.encode(kind, forKey: .kind)
            try c.encode(quantity, forKey: .quantity)
            try c.encode(unitPrice, forKey: .unitPrice)
            try c.encode(lineTotal, forKey: .lineTotal)
            try c.encode(manufacturer, forKey: .manufacturer)
            try c.encode(model, forKey: .model)
            try c.encode(partNumber, forKey: .partNumber)
            try c.encode(serialNumbers, forKey: .serialNumbers)
            try c.encode(categoryName, forKey: .categoryName)
        }
    }

    var vendor: String?
    var invoiceNumber: String?
    var purchaseOrderNumber: String?
    var invoiceDate: String?
    var currency: String?
    var total: Double?
    var lines: [Line]

    func encode(to encoder: Encoder) throws {
        enum K: String, CodingKey { case vendor, invoiceNumber, purchaseOrderNumber, invoiceDate, currency, total, lines }
        var c = encoder.container(keyedBy: K.self)
        try c.encode(vendor, forKey: .vendor)
        try c.encode(invoiceNumber, forKey: .invoiceNumber)
        try c.encode(purchaseOrderNumber, forKey: .purchaseOrderNumber)
        try c.encode(invoiceDate, forKey: .invoiceDate)
        try c.encode(currency, forKey: .currency)
        try c.encode(total, forKey: .total)
        try c.encode(lines, forKey: .lines)
    }
}

// MARK: - Model output

@Generable
nonisolated struct InvoiceHeaderOutput {
    @Guide(description: "The seller or supplier company that issued the invoice. Empty when not shown.")
    var vendor: String
    @Guide(description: "The seller’s invoice number exactly as printed. Empty when not shown.")
    var invoiceNumber: String
    @Guide(description: "The buyer’s purchase order or PO number exactly as printed. Empty when absent.")
    var purchaseOrderNumber: String
    @Guide(description: "The invoice date as yyyy-mm-dd. Empty when not shown.")
    var invoiceDate: String
    @Guide(description: "The 3-letter ISO currency code, such as USD, EUR or GBP. Empty when unclear.")
    var currency: String
    @Guide(description: "The grand total of the invoice as a plain number with no currency symbol. 0 when not shown.")
    var total: Double
}

@Generable
nonisolated enum InvoiceLineKindOutput {
    /// Hardware tracked one unit at a time: laptops, desktops, monitors, phones, tablets, docks, servers, network gear, printers.
    case asset
    /// Consumables and accessories counted by quantity: cables, adapters, mice, keyboards, headsets, toner, batteries, chargers.
    case stock
    /// Not a physical item: shipping, tax, fees, discounts, services, labor, licenses, subscriptions, warranties.
    case other
}

@Generable
nonisolated struct InvoiceLineOutput {
    @Guide(description: "The line item's description as printed.")
    var description: String
    @Guide(description: "asset for individually tracked hardware, stock for consumables and accessories counted by quantity, other for shipping, tax, fees, services, licenses and warranties.")
    var kind: InvoiceLineKindOutput
    @Guide(description: "Quantity ordered or shipped.")
    var quantity: Double
    @Guide(description: "Price per unit as a plain number. 0 when not shown.")
    var unitPrice: Double
    @Guide(description: "The line's extended total as a plain number. 0 when not shown.")
    var lineTotal: Double
    @Guide(description: "Manufacturer or brand, such as Dell or Apple. Empty when not shown.")
    var manufacturer: String
    @Guide(description: "Model name, such as Latitude 7450. Empty when not shown.")
    var model: String
    @Guide(description: "Manufacturer or vendor part number or SKU for the line. Empty when not shown.")
    var partNumber: String
    @Guide(description: "Every serial number printed for this line, copied exactly. Empty when none are shown.")
    var serialNumbers: [String]
}

@Generable
nonisolated struct InvoiceLinesOutput {
    @Guide(description: "Every line item in this part of the invoice, in order. Leave out subtotal and total rows.")
    var lines: [InvoiceLineOutput]
}

// MARK: - Reader

enum OnDeviceInvoiceReader {
    /// Recorded on the read so reviewers can tell who read it (`invoiceExtractions.readBy`).
    nonisolated static let readBy = "apple:on-device"

    /// Pages read from a PDF. Invoices past this are rare; the review lets a person add what was missed.
    private static let maxPages = 12

    private static let instructions = """
    You read purchase invoices for an IT asset inventory system. The text was taken from a PDF or scanned page; \
    table cells on one row are separated by " | ". Report only what the document says and never invent values. \
    Use an empty string, or 0 for amounts, when a value is absent or unreadable. \
    Write amounts as plain numbers with a dot for decimals and no thousands separators: "$1,249.00" is 1249.00 and \
    "€1.099,00" is 1099.00.
    """

    /// Nil when the device can read invoices, otherwise why it cannot (shown to the person).
    static var unavailableReason: String? {
        switch SystemLanguageModel.default.availability {
        case .available:
            return nil
        case .unavailable(.deviceNotEligible):
            return "This device does not support Apple Intelligence, so it cannot read invoices."
        case .unavailable(.appleIntelligenceNotEnabled):
            return "Turn on Apple Intelligence in Settings to read invoices on this device."
        case .unavailable(.modelNotReady):
            return "Apple Intelligence is still downloading. Try again in a few minutes."
        case .unavailable:
            return "Apple Intelligence is not available right now."
        }
    }

    static var isAvailable: Bool { unavailableReason == nil }

    /// Reads one invoice file. `progress` gets short status lines for the UI.
    static func read(
        data: Data,
        contentType: String,
        assetCategories: [String],
        stockCategories: [String],
        progress: @escaping (String) -> Void
    ) async throws -> DeviceInvoiceRead {
        if let reason = unavailableReason { throw NidusError(message: reason) }

        progress("Reading the text…")
        let text = try await InvoiceText.extract(data: data, contentType: contentType)
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).count >= 20 else {
            throw NidusError(message: "No text was found in this invoice. Try a clearer photo or the original PDF.")
        }

        let budget = inputBudget()
        progress("Finding the vendor and totals…")
        // The header is near the top; the total is near the bottom.
        let headerText = text.count <= budget ? text : String(text.prefix(budget * 2 / 3)) + "\n…\n" + String(text.suffix(budget / 3))
        let header = try await generate(InvoiceHeaderOutput.self, prompt: "Read the invoice header and grand total.\n\n\(headerText)")

        let chunks = chunk(text, size: budget)
        var lines: [InvoiceLineOutput] = []
        for (index, part) in chunks.enumerated() {
            try Task.checkCancellation()
            progress(chunks.count == 1 ? "Reading the line items…" : "Reading the line items (part \(index + 1) of \(chunks.count))…")
            lines += try await readLines(part)
        }

        var read = clean(header: header, lines: lines, source: text)
        if !assetCategories.isEmpty || !stockCategories.isEmpty {
            progress("Choosing categories…")
            for (kind, names) in [("asset", assetCategories), ("stock", stockCategories)] {
                let indices = read.lines.indices.filter { read.lines[$0].kind == kind }
                // Categories are a convenience; a failure here never fails the read.
                guard let picked = try? await pickCategories(for: indices.map { read.lines[$0] }, from: names) else { continue }
                for (index, name) in zip(indices, picked) { read.lines[index].categoryName = name }
            }
        }
        return read
    }

    /// Picks each line's category from the company's own list. The schema only allows those names (or None), so
    /// the model cannot invent one.
    private static func pickCategories(for lines: [DeviceInvoiceRead.Line], from names: [String]) async throws -> [String?] {
        let names = Array(names.prefix(60))
        let lines = Array(lines.prefix(40))
        guard !names.isEmpty, !lines.isEmpty else { return [] }
        let none = "None of these"
        let choice = DynamicGenerationSchema(name: "Category", anyOf: names + [none])
        let root = DynamicGenerationSchema(
            name: "Categories",
            properties: lines.indices.map { DynamicGenerationSchema.Property(name: "item\($0 + 1)", schema: DynamicGenerationSchema(referenceTo: "Category")) }
        )
        let schema = try GenerationSchema(root: root, dependencies: [choice])
        let items = lines.enumerated().map { index, line in
            "item\(index + 1): " + [line.manufacturer, line.model, line.description].compactMap { $0 }.joined(separator: " ")
        }
        let prompt = "Choose the best category for each item, or \"\(none)\" when nothing fits.\n\n" + items.joined(separator: "\n")
        let session = LanguageModelSession(instructions: "You file IT purchases into an inventory's categories.")
        let content = try await session.respond(to: prompt, schema: schema, options: GenerationOptions(samplingMode: .greedy)).content
        return lines.indices.map { index in
            let name = try? content.value(String.self, forProperty: "item\(index + 1)")
            return name.flatMap { names.contains($0) ? $0 : nil }
        }
    }

    // MARK: Generation

    /// Characters of invoice text per request, leaving room for instructions, schema and output.
    private static func inputBudget() -> Int {
        let tokens = SystemLanguageModel.default.contextSize
        // Roughly 3 characters per token for invoice text (numbers and codes tokenize poorly).
        return max(1_500, (tokens - 2_400) * 3)
    }

    private static func generate<T: Generable>(_ type: T.Type, prompt: String) async throws -> T {
        let session = LanguageModelSession(instructions: instructions)
        do {
            return try await session.respond(to: prompt, generating: type, options: GenerationOptions(samplingMode: .greedy)).content
        } catch {
            throw readable(error)
        }
    }

    /// Reads one part of the text; a part too long for the model is split in half and read again.
    private static func readLines(_ part: String, depth: Int = 0) async throws -> [InvoiceLineOutput] {
        let prompt = "List the line items in this part of the invoice.\n\n\(part)"
        let session = LanguageModelSession(instructions: instructions)
        do {
            return try await session.respond(to: prompt, generating: InvoiceLinesOutput.self, options: GenerationOptions(samplingMode: .greedy)).content.lines
        } catch LanguageModelError.contextSizeExceeded where depth < 3 && part.count > 400 {
            let halves = chunk(part, size: part.count / 2 + 1)
            var lines: [InvoiceLineOutput] = []
            for half in halves { lines += try await readLines(half, depth: depth + 1) }
            return lines
        } catch {
            throw readable(error)
        }
    }

    private static func readable(_ error: Error) -> Error {
        if error is CancellationError { return error }
        if case SystemLanguageModel.Error.assetsUnavailable = error {
            return NidusError(message: "Apple Intelligence is not ready on this device. Try again in a few minutes.")
        }
        guard let error = error as? LanguageModelError else {
            return NidusError(message: "The invoice could not be read on this device. Try again.")
        }
        switch error {
        case .contextSizeExceeded:
            return NidusError(message: "This invoice is too long to read on this device. Add its items by hand, or read it on the web.")
        case .guardrailViolation, .refusal:
            return NidusError(message: "Apple Intelligence would not read this invoice.")
        case .unsupportedLanguageOrLocale:
            return NidusError(message: "Apple Intelligence cannot read this invoice's language yet.")
        default:
            return NidusError(message: "The invoice could not be read on this device. Try again.")
        }
    }

    /// Splits on line breaks into parts of at most `size` characters.
    static func chunk(_ text: String, size: Int) -> [String] {
        var parts: [String] = []
        var current = ""
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if current.count + line.count + 1 > size, !current.isEmpty {
                parts.append(current)
                current = ""
            }
            current += (current.isEmpty ? "" : "\n") + line.prefix(size)
        }
        if !current.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { parts.append(current) }
        return parts
    }

    // MARK: Cleanup

    /// Turns the model's output into a read for Nidus. Serials and part numbers the text does not contain are
    /// dropped (the small model sometimes makes them up), and duplicate lines from overlapping parts are merged.
    static func clean(header: InvoiceHeaderOutput, lines: [InvoiceLineOutput], source: String) -> DeviceInvoiceRead {
        let haystack = compact(source)
        let digits = String(source.filter(\.isNumber))
        /// Whether an amount is printed in the text, whatever the separators ("€1.099,00" and "1,099.00" both hold "109900").
        func printed(_ value: Double) -> Bool { digits.contains(String(format: "%.2f", value).filter(\.isNumber)) }
        func appears(_ value: String) -> Bool { let v = compact(value); return v.count >= 3 && haystack.contains(v) }
        func text(_ value: String) -> String? {
            let t = value.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        /// Model output is checked before use: a NaN, infinite, negative or absurd amount is dropped.
        func amount(_ value: Double) -> Double? { value.isFinite && value > 0 && value < 1_000_000_000 ? value : nil }
        /// A quantity the model made up (NaN, infinite, zero, negative, huge) counts as one, so `Int(_:)` can't trap.
        func count(_ value: Double) -> Double { value.isFinite && value >= 1 && value <= 100_000 ? value.rounded(.down) : 1 }

        var seen = Set<String>()
        var out: [DeviceInvoiceRead.Line] = []
        for line in lines {
            guard var description = text(line.description) else { continue }
            let kind: String = switch line.kind { case .asset: "asset"; case .stock: "stock"; case .other: "other" }
            let serials = Array(NSOrderedSet(array: line.serialNumbers.compactMap(text).filter(appears))) as? [String] ?? []
            var part = text(line.partNumber).flatMap { appears($0) ? $0 : nil }
            // Rows read without column breaks run the quantity into the part number ("6 HP-CF259A").
            let readQuantity = count(line.quantity)
            let quantityPrefix = "\(Int(readQuantity)) "
            if let p = part, p.hasPrefix(quantityPrefix) { part = text(String(p.dropFirst(quantityPrefix.count))) }
            for prefix in [quantityPrefix, part.map { "\($0) " }].compactMap({ $0 }) where description.hasPrefix(prefix) {
                description = text(String(description.dropFirst(prefix.count))) ?? description
            }
            var quantity = readQuantity
            let (unitPrice, lineTotal) = rescale(unit: amount(line.unitPrice), total: amount(line.lineTotal), quantity: quantity, printed: printed)
            // OCR often drops a lone digit in the quantity column; the amounts still say how many there were.
            if let unitPrice, let lineTotal, unitPrice > 0, abs(unitPrice * quantity - lineTotal) > max(0.02, lineTotal * 0.01) {
                let derived = (lineTotal / unitPrice).rounded()
                if derived >= 1, derived <= 100_000, abs(derived * unitPrice - lineTotal) <= max(0.02, lineTotal * 0.005) { quantity = derived }
            }
            let key = "\(description.lowercased())|\(part ?? "")|\(line.quantity)|\(line.lineTotal)"
            if !seen.insert(key).inserted { continue }
            out.append(.init(
                description: description,
                kind: kind,
                quantity: quantity,
                unitPrice: unitPrice,
                lineTotal: lineTotal,
                manufacturer: text(line.manufacturer),
                model: text(line.model),
                partNumber: part,
                serialNumbers: serials,
                categoryName: nil
            ))
        }

        let date = text(header.invoiceDate).flatMap { $0.wholeMatch(of: /\d{4}-\d{2}-\d{2}/) != nil ? $0 : nil }
        let currency = text(header.currency)?.uppercased()
        return DeviceInvoiceRead(
            vendor: text(header.vendor),
            invoiceNumber: text(header.invoiceNumber).flatMap { appears($0) ? $0 : nil },
            purchaseOrderNumber: text(header.purchaseOrderNumber).flatMap { appears($0) ? $0 : nil },
            invoiceDate: date,
            currency: currency.flatMap { $0.wholeMatch(of: /[A-Z]{3}/) != nil ? $0 : nil },
            total: amount(header.total),
            lines: out
        )
    }

    /// Repairs the small model's usual amount slips: a thousands separator read as a decimal point ("1.099,00" as
    /// 1.099), or the line total given as the unit price. A repair is used only when the result is printed on the invoice.
    static func rescale(unit: Double?, total: Double?, quantity: Double, printed: (Double) -> Bool) -> (Double?, Double?) {
        guard let unit, let total, quantity > 0 else { return (unit, total) }
        func close(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= max(0.02, b * 0.01) }
        if close(unit * quantity, total) { return (unit, total) }
        if close(unit * 1_000 * quantity, total), printed(unit * 1_000) { return (unit * 1_000, total) }
        if close(unit * quantity, total * 1_000), printed(total * 1_000) { return (unit, total * 1_000) }
        if quantity > 1, close(unit, total), printed(total / quantity) { return (total / quantity, total) }
        return (unit, total)
    }

    /// Letters and digits only, uppercased, so "SN 12-34" matches "sn1234" in the source text.
    private static func compact(_ value: String) -> String {
        String(value.uppercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }.map(Character.init))
    }
}

// MARK: - Text extraction

/// Off the main actor: parsing, rendering and OCR of up to 12 pages would otherwise freeze the screen.
nonisolated enum InvoiceText {
    /// The invoice's text, one printed row per line. PDFs use their own text layer; scanned pages and photos use OCR.
    @concurrent static func extract(data: Data, contentType: String) async throws -> String {
        if contentType == "application/pdf" {
            guard let document = PDFDocument(data: data) else {
                throw NidusError(message: "This PDF could not be opened.")
            }
            var pages: [String] = []
            for index in 0 ..< min(document.pageCount, 12) {
                let pageExtract: (embedded: String?, image: CGImage?)? = autoreleasepool {
                    guard let page = document.page(at: index) else { return nil }
                    let embedded = rows(of: page)
                    if embedded.count >= 40 {
                        return (embedded, nil)
                    }
                    return (nil, render(page))
                }
                guard let pageExtract else { continue }
                if let embedded = pageExtract.embedded {
                    pages.append(embedded)
                } else if let image = pageExtract.image {
                    pages.append(try await recognize(image))
                }
            }
            return pages.joined(separator: "\n\n")
        }
        guard let image = Self.cgImage(from: data) else {
            throw NidusError(message: "This file could not be opened as an image.")
        }
        return try await recognize(onWhite(image))
    }

    /// The image over a white background: OCR finds nothing in dark text on a transparent PNG.
    private static func onWhite(_ image: CGImage) -> CGImage {
        guard image.alphaInfo != .none, image.alphaInfo != .noneSkipLast, image.alphaInfo != .noneSkipFirst,
              let context = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return image }
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(rect)
        context.draw(image, in: rect)
        return context.makeImage() ?? image
    }

    /// A page at about 200 dpi, enough for small print in OCR.
    private static func render(_ page: PDFPage) -> CGImage? {
        let bounds = page.bounds(for: .mediaBox)
        let scale = min(200.0 / 72.0, 4_000 / max(bounds.width, bounds.height, 1))
        let thumbnail = page.thumbnail(of: CGSize(width: bounds.width * scale, height: bounds.height * scale), for: .mediaBox)
        #if canImport(UIKit)
        return thumbnail.cgImage
        #else
        return thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil)
        #endif
    }

    private static func cgImage(from data: Data) -> CGImage? {
        #if canImport(UIKit)
        return UIImage(data: data)?.cgImage
        #else
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
        #endif
    }

    /// OCR, with words regrouped into printed rows so table columns stay on one line (" | " between cells).
    static func recognize(_ image: CGImage) async throws -> String {
        var request = RecognizeTextRequest()
        request.recognitionLevel = .accurate
        // Language correction "fixes" serials and part numbers into words.
        request.usesLanguageCorrection = false
        // Invoice print is small: a single-digit quantity is well under the default 1/32 of the page height.
        request.minimumTextHeightFraction = 0.006
        // Guessing the language per line turns digits into accented letters; use the person's own languages.
        request.automaticallyDetectsLanguage = false
        request.recognitionLanguages = Array(Set(Locale.preferredLanguages.map { Locale.Language(identifier: $0) } + [Locale.Language(identifier: "en-US")]))
        let observations = try await request.perform(on: image)

        let cells = observations.compactMap { observation -> Cell? in
            guard let text = observation.topCandidates(1).first?.string else { return nil }
            return Cell(text: text, rect: observation.boundingBox.cgRect)
        }
        return join(cells)
    }

    /// The PDF's own text, regrouped into printed rows like OCR (a PDF's text often lists each table cell alone).
    private static func rows(of page: PDFPage) -> String {
        let bounds = page.bounds(for: .mediaBox)
        guard let lines = page.selection(for: bounds)?.selectionsByLine() else { return "" }
        let cells = lines.compactMap { line -> Cell? in
            guard let text = line.string?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
            return Cell(text: text, rect: line.bounds(for: page))
        }
        return join(cells).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private struct Cell { let text: String; let rect: CGRect }

    /// Cells on the same printed row (by vertical overlap) joined left to right with " | ", rows top to bottom.
    /// Both Vision and PDF coordinates have their origin at the bottom left.
    private static func join(_ cells: [Cell]) -> String {
        var rows: [[Cell]] = []
        for cell in cells.sorted(by: { $0.rect.midY > $1.rect.midY }) {
            if let last = rows.last?.first, abs(last.rect.midY - cell.rect.midY) < max(last.rect.height, cell.rect.height) * 0.5 {
                rows[rows.count - 1].append(cell)
            } else {
                rows.append([cell])
            }
        }
        return rows
            .map { $0.sorted { $0.rect.minX < $1.rect.minX }.map(\.text).joined(separator: " | ") }
            .joined(separator: "\n")
    }
}
