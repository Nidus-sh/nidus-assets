import ExpoModulesCore
import Foundation

/// The shared reader throws these; the Swift app defined its own in Core.
struct NidusError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

nonisolated private func onMain<T: Sendable>(_ work: @MainActor () -> T) -> T {
    if Thread.isMainThread {
        return MainActor.assumeIsolated(work)
    }
    return DispatchQueue.main.sync {
        MainActor.assumeIsolated(work)
    }
}

/// `invoice-reader`: Apple's on-device model reads an invoice file. Nothing is sent anywhere.
nonisolated public final class InvoiceReaderModule: Module, @unchecked Sendable {
    public func definition() -> ModuleDefinition {
        Name("InvoiceReader")
        Events("onProgress")

        /// Null when the reader can run on this device, else why it can't.
        Function("unavailableReason") { () -> String? in
            onMain { OnDeviceInvoiceReader.unavailableReason }
        }

        Constant("readBy") { OnDeviceInvoiceReader.readBy }

        /// Reads a local file (`file://…`) and returns the read as JSON text (`DeviceInvoiceRead`).
        AsyncFunction("read") { [weak self] (fileUri: String, contentType: String, assetCategories: [String], stockCategories: [String]) async throws -> String in
            guard let url = URL(string: fileUri) else { throw NidusError(message: "The invoice file could not be opened.") }
            let data = try Data(contentsOf: url)
            let read = try await OnDeviceInvoiceReader.read(
                data: data,
                contentType: contentType,
                assetCategories: assetCategories,
                stockCategories: stockCategories
            ) { line in
                self?.sendEvent("onProgress", ["message": line])
            }
            let json = try JSONEncoder().encode(read)
            return String(decoding: json, as: UTF8.self)
        }
    }
}
