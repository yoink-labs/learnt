import SwiftUI
import WebKit
import UniformTypeIdentifiers
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
struct LearntMacApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

  var body: some Scene {
    Window("learnt", id: "main") {
      Group {
        if let properties = appDelegate.properties {
          ReactNativeView(factory: appDelegate.reactNativeFactory, properties: properties)
        } else {
          ProgressView("Opening your library…")
        }
      }
      .frame(minWidth: 640, minHeight: 420)
    }
    .defaultSize(width: 1100, height: 720)
    .commands {
      // One lesson window; the standard app, Edit (copy/paste in the composer) and Window menus stay.
      CommandGroup(replacing: .newItem) {}
      CommandGroup(after: .appInfo) {
        Button("Settings…") {
          NotificationCenter.default.post(name: LearntLaunch.openSettings, object: nil)
        }
        .keyboardShortcut(",", modifiers: .command)
      }
    }
  }
}

// MARK: - Launch handoff

/// What the launcher (`learnt --mac-app …`) handed this process: the host's loopback URL and a
/// single-use launch token, either
/// - in the environment (LEARNT_HOST_URL, LEARNT_LAUNCH_TOKEN), removed at once so nothing this
///   process starts inherits it; or
/// - in a launch file whose path comes as `--launch-file <path>` (for launchers that can't set the
///   environment, e.g. `open -n learnt.app --args --launch-file …`). The file must sit directly in
///   the private launch directory, be a regular file of this user with no group/other access; it is
///   read and deleted before anything else happens.
/// The token itself is never accepted as an argument (arguments are visible in `ps`). JS trades it
/// for an in-memory session and never stores it.
struct LaunchHandoff {
  let hostUrl: String?
  var launchToken: String?
  /// Optional lesson to open first (`--lesson <id>`), e.g. the one the browser has open.
  let lessonId: String?
  /// Why a launch file was refused, shown instead of signing in.
  var launchFileError: String? = nil

  static func take() -> LaunchHandoff {
    let env = ProcessInfo.processInfo.environment
    let args = ProcessInfo.processInfo.arguments
    func arg(_ name: String) -> String? {
      guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
      return args[i + 1]
    }
    defer { unsetenv("LEARNT_LAUNCH_TOKEN") }
    if let token = env["LEARNT_LAUNCH_TOKEN"] {
      return LaunchHandoff(
        hostUrl: env["LEARNT_HOST_URL"] ?? arg("--host-url"),
        launchToken: token,
        lessonId: env["LEARNT_LESSON_ID"] ?? arg("--lesson"))
    }
    if let path = arg("--launch-file") {
      switch LaunchFile.take(path: path) {
      case .success(let file):
        return LaunchHandoff(hostUrl: file.hostUrl, launchToken: file.token, lessonId: file.lessonId ?? arg("--lesson"))
      case .failure(let error):
        return LaunchHandoff(hostUrl: nil, launchToken: nil, lessonId: nil, launchFileError: error.message)
      }
    }
    return LaunchHandoff(hostUrl: env["LEARNT_HOST_URL"] ?? arg("--host-url"), launchToken: nil, lessonId: arg("--lesson"))
  }

  var initialProperties: [AnyHashable: Any] {
    var props: [AnyHashable: Any] = [:]
    if let hostUrl { props["hostUrl"] = hostUrl }
    if let lessonId { props["lessonId"] = lessonId }
    if let launchFileError { props["launchError"] = launchFileError }
    return props
  }
}

// React Native logs initial properties in debug builds. Keep the credential behind a one-shot
// native module and pass only non-secret routing information to the root view.
@objc(LearntLaunch)
final class LearntLaunch: RCTEventEmitter {
  static let openSettings = Notification.Name("LearntOpenSettings")
  private var settingsObserver: NSObjectProtocol?
  private static let appearanceKey = "learnt.deviceAppearance"

  override func supportedEvents() -> [String]! { [Self.openSettings.rawValue] }

  override func startObserving() {
    settingsObserver = NotificationCenter.default.addObserver(forName: Self.openSettings, object: nil, queue: .main) { [weak self] _ in
      self?.sendEvent(withName: Self.openSettings.rawValue, body: nil)
    }
  }

  override func stopObserving() {
    if let settingsObserver {
      NotificationCenter.default.removeObserver(settingsObserver)
    }
    settingsObserver = nil
  }

  @objc(readAppearance:rejecter:)
  func readAppearance(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(UserDefaults.standard.string(forKey: Self.appearanceKey))
  }

  @objc(writeAppearance:)
  func writeAppearance(_ json: String) {
    UserDefaults.standard.set(json, forKey: Self.appearanceKey)
  }

  fileprivate static var browserSession: String?
  fileprivate static var hostUrl: String? { handoff?.hostUrl }
  private static var handoff: LaunchHandoff?

  static func configure(_ launch: LaunchHandoff) {
    handoff = launch
  }

  @objc(takeToken:rejecter:)
  func takeToken(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let token = Self.handoff?.launchToken
    Self.handoff?.launchToken = nil
    resolve(token)
  }
  @objc(setBrowserSession:resolver:rejecter:)
  func setBrowserSession(_ token: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    Self.browserSession = token
    resolve(nil)
  }
}

// MARK: - Embedded classroom

@objc(LearntClassroomManager)
final class LearntClassroomManager: RCTViewManager {
  override func view() -> NSView! { LearntClassroom() }
}

final class LearntClassroom: NSView, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  private var web: WKWebView?
  private var origin: URL?
  private var ready = false

  @objc var request: NSDictionary? {
    didSet { openClassroom() }
  }

  private func openClassroom() {
    guard let request, let rawOrigin = LearntLaunch.hostUrl,
          let origin = URL(string: rawOrigin), origin.scheme == "http",
          origin.host == "127.0.0.1" || origin.host == "localhost",
          origin.port != nil, (origin.path.isEmpty || origin.path == "/"), origin.user == nil, origin.password == nil,
          origin.query == nil, origin.fragment == nil,
          let lesson = request["lessonId"] as? String,
          let credential = LearntLaunch.browserSession else { return }
    if web != nil {
      if ready { publishRequest() }
      return
    }
    var url = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
    url.path = "/auth/embedded"
    url.queryItems = [URLQueryItem(name: "lesson", value: lesson)]
    guard let endpoint = url.url else { return }
    self.origin = origin
    var navigation = URLRequest(url: endpoint)
    navigation.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization")

    let view = WKWebView()
    view.translatesAutoresizingMaskIntoConstraints = false
    view.navigationDelegate = self
    view.uiDelegate = self
    addSubview(view)
    NSLayoutConstraint.activate([
      view.leadingAnchor.constraint(equalTo: leadingAnchor), view.trailingAnchor.constraint(equalTo: trailingAnchor),
      view.topAnchor.constraint(equalTo: topAnchor), view.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    web = view
    view.load(navigation)
  }

  private func publishRequest() {
    guard let request, let data = try? JSONSerialization.data(withJSONObject: [
      "mode": request["mode"] as? String ?? "",
      "draft": request["draft"] as? String ?? "",
      "id": request["id"] as? Int ?? 0,
    ]), let json = String(data: data, encoding: .utf8) else { return }
    guard allowed(web?.url), web?.url?.path == "/" else { return }
    web?.evaluateJavaScript("window.learntMacRequest = " + json + "; window.dispatchEvent(new Event('learnt:mac-request'));")
  }

  private func allowed(_ url: URL?) -> Bool {
    guard let url, let origin else { return false }
    return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port
      && url.user == nil && url.password == nil
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
    publishRequest()
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard allowed(action.request.url) else { return decisionHandler(.cancel) }
    if action.shouldPerformDownload { return decisionHandler(.download) }
    guard action.targetFrame?.isMainFrame == true else { return decisionHandler(.cancel) }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    decisionHandler(allowed(response.response.url) ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    guard frame.isMainFrame, allowed(frame.request.url), let window else { return completionHandler(nil) }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.allowedContentTypes = [.image, .pdf]
    panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                completionHandler: @escaping (URL?) -> Void) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    guard let window else { return completionHandler(nil) }
    panel.beginSheetModal(for: window) { response in completionHandler(response == .OK ? panel.url : nil) }
  }

}

// MARK: - App Delegate

class AppDelegate: NSObject, NSApplicationDelegate, ObservableObject {
  private let reactNativeDelegate: ReactNativeDelegate
  let reactNativeFactory: RCTReactNativeFactory
  @Published private(set) var properties: [AnyHashable: Any]?
  private var packagedHost: PackagedHost?

  override init() {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    super.init()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    let launch = LaunchHandoff.take()
    guard launch.hostUrl == nil, launch.launchToken == nil, launch.launchFileError == nil,
          let resources = Bundle.main.resourceURL,
          let release = Bundle.main.object(forInfoDictionaryKey: "LearntPackageRelease") as? String else {
      configure(launch)
      return
    }
    let host = PackagedHost()
    packagedHost = host
    host.start(resources: resources, release: release) { [weak self] reply in
      var handoff = launch
      if let reply, reply.release == release, let url = reply.hostUrl, let token = reply.token {
        handoff = LaunchHandoff(hostUrl: url, launchToken: token, lessonId: launch.lessonId)
      } else if let runningRelease = reply?.release, runningRelease != release {
        handoff.launchFileError = "Another version of learnt has this library open. Quit that version, then reopen this one."
      } else {
        handoff.launchFileError = reply?.error ?? "Could not start the local library. Reopen learnt to try again."
      }
      if handoff.launchFileError != nil {
        _ = self?.packagedHost?.stop(completion: {})
      }
      self?.configure(handoff)
    }
  }

  private func configure(_ launch: LaunchHandoff) {
    LearntLaunch.configure(launch)
    properties = launch.initialProperties
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    var waiting = true
    let finish = {
      guard waiting else { return }
      waiting = false
      sender.reply(toApplicationShouldTerminate: true)
    }
    guard packagedHost?.stop(completion: finish) == true else { return .terminateNow }
    DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: finish)
    return .terminateLater
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    true
  }
}

// MARK: - React Native Delegate

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func sourceURL(for bridge: RCTBridge) -> URL? {
    bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

// MARK: - React Native SwiftUI View

struct ReactNativeView: NSViewRepresentable {
  let factory: RCTReactNativeFactory
  let properties: [AnyHashable: Any]

  func makeNSView(context: Context) -> NSView {
    factory.rootViewFactory.view(withModuleName: "LearntMac", initialProperties: properties)
  }

  func updateNSView(_ nsView: NSView, context: Context) {}
}
