// SYNC LIFE on-device text recognition for iOS (Apple Vision). Capacitor 8 local plugin.
// JS name "VisionTextRecognition"; contract: apps/mobile/src/ocr/types.ts (VisionTextRecognitionPlugin).
// - Reads a file:// image from the app's own cache (written by @capacitor/filesystem).
// - VNRecognizeTextRequest runs entirely on the device: no network, no image upload.
// - Returns per-line text and confidence plus per-word boxes (split on whitespace so
//   times such as "08:00-16:00" stay one word), normalised with a bottom-left origin
//   relative to the upright image, and the upright pixel size.
// UNVERIFIED: written without Xcode; build and test on a Mac (docs/platform/IOS-SIDELOADING.md).
import Capacitor
import Foundation
import ImageIO
import Vision

@objc(VisionTextRecognitionPlugin)
public class VisionTextRecognitionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VisionTextRecognitionPlugin"
    public let jsName = "VisionTextRecognition"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognizeText", returnType: CAPPluginReturnPromise)
    ]

    private static let maxBytes = 25 * 1024 * 1024
    private let queue = DispatchQueue(label: "synclife.vision-text", qos: .userInitiated)

    @objc func recognizeText(_ call: CAPPluginCall) {
        // Only files in this app's Caches directory (where the scratch copy is written).
        guard let path = call.getString("path"), let url = URL(string: path), url.isFileURL,
              let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
              url.resolvingSymlinksInPath().path.hasPrefix(caches.resolvingSymlinksInPath().path + "/") else {
            call.reject("A file URL in the app's cache is required", "invalid_argument")
            return
        }
        let languages = call.getArray("languages", String.self) ?? ["en-GB"]
        let fast = call.getString("level") == "fast"
        let correction = call.getBool("usesLanguageCorrection") ?? false

        queue.async {
            if let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size > Self.maxBytes {
                call.reject("The image is too large", "invalid_argument")
                return
            }
            guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
                call.reject("The image could not be decoded", "invalid_argument")
                return
            }
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
            let rawOrientation = (properties?[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let orientation = CGImagePropertyOrientation(rawValue: rawOrientation) ?? .up
            let sideways: Set<CGImagePropertyOrientation> = [.left, .leftMirrored, .right, .rightMirrored]
            let width = sideways.contains(orientation) ? image.height : image.width
            let height = sideways.contains(orientation) ? image.width : image.height

            let request = VNRecognizeTextRequest()
            request.recognitionLevel = fast ? .fast : .accurate
            request.recognitionLanguages = languages
            request.usesLanguageCorrection = correction
            do {
                try VNImageRequestHandler(cgImage: image, orientation: orientation, options: [:]).perform([request])
            } catch {
                call.reject("Text recognition failed", "internal")
                return
            }

            var observations: [[String: Any]] = []
            for observation in request.results ?? [] {
                guard let candidate = observation.topCandidates(1).first else { continue }
                let text = candidate.string
                var words: [[String: Any]] = []
                var index = text.startIndex
                while index < text.endIndex {
                    if text[index].isWhitespace {
                        index = text.index(after: index)
                        continue
                    }
                    var end = index
                    while end < text.endIndex && !text[end].isWhitespace { end = text.index(after: end) }
                    let range = index..<end
                    if let box = try? candidate.boundingBox(for: range) {
                        words.append(["text": String(text[range]), "box": Self.rect(box.boundingBox)])
                    }
                    index = end
                }
                observations.append([
                    "text": text,
                    "confidence": Double(candidate.confidence),
                    "box": Self.rect(observation.boundingBox),
                    "words": words,
                ])
            }
            call.resolve(["width": width, "height": height, "observations": observations])
        }
    }

    private static func rect(_ r: CGRect) -> [String: Double] {
        ["x": Double(r.origin.x), "y": Double(r.origin.y), "width": Double(r.size.width), "height": Double(r.size.height)]
    }
}
