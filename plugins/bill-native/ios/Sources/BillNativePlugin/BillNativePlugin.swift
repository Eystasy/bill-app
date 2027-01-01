import Foundation
import Capacitor
import UIKit
import Vision
import Security

@objc(BillNativePlugin)
public class BillNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BillNativePlugin"
    public let jsName = "BillNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognize", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readClipboardImage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "secureDelete", returnType: CAPPluginReturnPromise)
    ]

    private let keychainService = "top.okkk.bill.secure"

    // MARK: - Vision OCR

    @objc func recognize(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var image: UIImage?
            if let b64 = call.getString("base64"), let data = Data(base64Encoded: b64) {
                image = UIImage(data: data)
            } else {
                // Screenshot handed over by the Shortcuts workflow.
                image = UIPasteboard.general.image
            }
            guard let uiImage = image, let cgImage = uiImage.cgImage else {
                call.reject("没有可识别的图片")
                return
            }
            let orientation = Self.visionOrientation(uiImage.imageOrientation)

            DispatchQueue.global(qos: .userInitiated).async {
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = true
                request.recognitionLanguages = ["zh-Hans", "en-US"]
                do {
                    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
                    try handler.perform([request])
                    let lines = (request.results ?? [])
                        .compactMap { $0.topCandidates(1).first?.string }
                    call.resolve(["lines": lines])
                } catch {
                    call.reject("文字识别失败：\(error.localizedDescription)")
                }
            }
        }
    }

    // MARK: - Clipboard

    @objc func readClipboardImage(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let image = UIPasteboard.general.image else {
                call.resolve([:])
                return
            }
            guard let data = image.jpegData(compressionQuality: 0.95) else {
                call.reject("剪贴板图片无法读取")
                return
            }
            call.resolve([
                "base64": data.base64EncodedString(),
                "width": Int(image.size.width * image.scale),
                "height": Int(image.size.height * image.scale)
            ])
        }
    }

    // MARK: - Keychain

    @objc func secureSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("缺少 key 或 value")
            return
        }
        guard let data = value.data(using: .utf8) else {
            call.reject("无法编码凭据")
            return
        }
        let query = baseQuery(key)
        let attrs: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        SecItemDelete(query as CFDictionary)
        var add = query
        add.merge(attrs) { _, new in new }
        let status = SecItemAdd(add as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject("写入钥匙串失败 (\(status))")
        }
    }

    @objc func secureGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("缺少 key")
            return
        }
        var query = baseQuery(key)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
            return
        }
        guard status == errSecSuccess, let data = item as? Data,
              let value = String(data: data, encoding: .utf8) else {
            call.reject("读取钥匙串失败 (\(status))")
            return
        }
        call.resolve(["value": value])
    }

    @objc func secureDelete(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("缺少 key")
            return
        }
        let status = SecItemDelete(baseQuery(key) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            call.resolve()
        } else {
            call.reject("删除钥匙串条目失败 (\(status))")
        }
    }

    private func baseQuery(_ key: String) -> [String: Any] {
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: key
        ]
    }

    private static func visionOrientation(_ orientation: UIImage.Orientation) -> CGImagePropertyOrientation {
        switch orientation {
        case .up: return .up
        case .upMirrored: return .upMirrored
        case .down: return .down
        case .downMirrored: return .downMirrored
        case .left: return .left
        case .leftMirrored: return .leftMirrored
        case .right: return .right
        case .rightMirrored: return .rightMirrored
        @unknown default: return .up
        }
    }
}
