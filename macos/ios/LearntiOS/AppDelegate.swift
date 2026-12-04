import UIKit
import CryptoKit
import Security
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

/// The JS app registered in ../index.js (one registration, shared with the Mac app).
let reactModuleName = "LearntMac"

// The template's AppDelegate (RN 0.83), adapted to the UIScene life cycle: apps built against the
// iOS 27 SDK must adopt scenes, so the window and `learnt://` URLs arrive through SceneDelegate.
@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    return true
  }

  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
  }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let factory = (UIApplication.shared.delegate as? AppDelegate)?.reactNativeFactory else { return }

    // Linking.getInitialURL() (RCTLinkingManager) reads the pre-scene launch options: hand it the
    // URL (learnt://pair?…) or universal link that launched the app under those keys. Raw strings:
    // the UIApplication.LaunchOptionsKey constants are deprecated since iOS 26.
    var launchOptions: [AnyHashable: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions["UIApplicationLaunchOptionsURLKey"] = url
    } else if let activity = connectionOptions.userActivities.first(where: { $0.activityType == NSUserActivityTypeBrowsingWeb }) {
      launchOptions["UIApplicationLaunchOptionsUserActivityDictionaryKey"] = [
        "UIApplicationLaunchOptionsUserActivityTypeKey": activity.activityType,
        "UIApplicationLaunchOptionsUserActivityKey": activity,
      ]
    }

    let window = UIWindow(windowScene: windowScene)
    self.window = window
    factory.startReactNative(
      withModuleName: reactModuleName,
      in: window,
      launchOptions: launchOptions.isEmpty ? nil : launchOptions
    )
  }

  // URLs opened while the app runs: Linking's 'url' event.
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      RCTLinkingManager.application(UIApplication.shared, open: context.url, options: [:])
    }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    RCTLinkingManager.application(
      UIApplication.shared,
      continue: userActivity,
      restorationHandler: { _ in }
    )
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

/// Use the operating system's AES-GCM and P-256 implementations for the phone's remote connection.
@objc(LearntRemoteCrypto)
final class LearntRemoteCrypto: NSObject, URLSessionTaskDelegate {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  private func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  private func decodeKey(_ value: String) throws -> Data {
    let padded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "="
    guard let key = Data(base64Encoded: padded), key.count == 32 else { throw CryptoKitError.incorrectKeySize }
    return key
  }

  @objc func nonce(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    var data = Data(count: 32)
    let result = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
    if result == errSecSuccess { resolve(base64url(data)) }
    else { reject("E_REMOTE_CRYPTO", "Could not generate random data", nil) }
  }

  @objc func key(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    let key = P256.Signing.PrivateKey()
    resolve(["privateKey": base64url(key.rawRepresentation), "publicKey": base64url(key.publicKey.x963Representation)])
  }

  @objc func seal(_ key: String, context: String, text: String,
                  resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    do {
      let box = try AES.GCM.seal(Data(text.utf8), using: SymmetricKey(data: decodeKey(key)), authenticating: Data(context.utf8))
      resolve(box.combined?.base64EncodedString())
    } catch { reject("E_REMOTE_CRYPTO", "Could not encrypt the remote frame", nil) }
  }

  @objc func open(_ key: String, context: String, encrypted: String,
                  resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    do {
      guard let bytes = Data(base64Encoded: encrypted) else { throw CryptoKitError.incorrectParameterSize }
      let box = try AES.GCM.SealedBox(combined: bytes)
      let plain = try AES.GCM.open(box, using: SymmetricKey(data: decodeKey(key)), authenticating: Data(context.utf8))
      guard let text = String(data: plain, encoding: .utf8) else { throw CryptoKitError.incorrectParameterSize }
      resolve(text)
    } catch { reject("E_REMOTE_CRYPTO", "Could not authenticate the remote frame", nil) }
  }

  @objc func post(_ url: String, body: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let target = URL(string: url), target.scheme == "https", target.user == nil, target.password == nil else {
      reject("E_RELAY_NETWORK", "Expected an HTTPS relay origin", nil)
      return
    }
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForResource = 6
    let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    var request = URLRequest(url: target)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = Data(body.utf8)
    session.dataTask(with: request) { data, response, _ in
      defer { session.finishTasksAndInvalidate() }
      guard let response = response as? HTTPURLResponse, let data = data,
            let body = String(data: data, encoding: .utf8) else {
        reject("E_RELAY_NETWORK", "Cannot reach the relay", nil)
        return
      }
      resolve(["status": response.statusCode, "body": body] as [String: Any])
    }.resume()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  @objc func sign(_ key: String, message: String,
                  resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    do {
      let privateKey = try P256.Signing.PrivateKey(rawRepresentation: decodeKey(key))
      resolve(base64url(try privateKey.signature(for: Data(message.utf8)).rawRepresentation))
    } catch { reject("E_REMOTE_CRYPTO", "Could not sign the relay challenge", nil) }
  }
}
