import SwiftUI
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
struct LearntMacApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

  var body: some Scene {
    Window("learnt", id: "main") {
      ReactNativeView(factory: appDelegate.reactNativeFactory, properties: appDelegate.properties)
        .frame(minWidth: 640, minHeight: 420)
    }
    .defaultSize(width: 1100, height: 720)
    .commands {
      // One lesson window; the standard app, Edit (copy/paste in the composer) and Window menus stay.
      CommandGroup(replacing: .newItem) {}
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
final class LearntLaunch: NSObject {
  private static var handoff = LaunchHandoff.take()
  static let properties = handoff.initialProperties

  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(takeToken:rejecter:)
  func takeToken(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let token = Self.handoff.launchToken
    Self.handoff.launchToken = nil
    resolve(token)
  }
}

// MARK: - App Delegate

class AppDelegate: NSObject, NSApplicationDelegate {
  private let reactNativeDelegate: ReactNativeDelegate
  let reactNativeFactory: RCTReactNativeFactory
  let properties = LearntLaunch.properties

  override init() {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    super.init()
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
