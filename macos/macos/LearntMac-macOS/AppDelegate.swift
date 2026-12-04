import SwiftUI
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
struct LearntMacApp: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

  var body: some Scene {
    Window("learnt", id: "main") {
      ReactNativeView(factory: appDelegate.reactNativeFactory, launch: appDelegate.launch)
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
/// single-use launch token, in the environment (LEARNT_HOST_URL, LEARNT_LAUNCH_TOKEN) or, when the
/// launcher only prints the command (`--no-open`), as `--host-url` / `--launch-token` arguments.
/// The environment copy is removed at once so nothing this process starts inherits it; JS trades
/// the token for an in-memory session and never stores it.
struct LaunchHandoff {
  let hostUrl: String?
  let launchToken: String?
  /// Optional lesson to open first (`--lesson <id>`), e.g. the one the browser has open.
  let lessonId: String?

  static func take() -> LaunchHandoff {
    let env = ProcessInfo.processInfo.environment
    let args = ProcessInfo.processInfo.arguments
    func arg(_ name: String) -> String? {
      guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
      return args[i + 1]
    }
    let handoff = LaunchHandoff(
      hostUrl: env["LEARNT_HOST_URL"] ?? arg("--host-url"),
      launchToken: env["LEARNT_LAUNCH_TOKEN"] ?? arg("--launch-token"),
      lessonId: env["LEARNT_LESSON_ID"] ?? arg("--lesson"))
    unsetenv("LEARNT_LAUNCH_TOKEN")
    return handoff
  }

  var initialProperties: [AnyHashable: Any] {
    var props: [AnyHashable: Any] = [:]
    if let hostUrl { props["hostUrl"] = hostUrl }
    if let launchToken { props["launchToken"] = launchToken }
    if let lessonId { props["lessonId"] = lessonId }
    return props
  }
}

// MARK: - App Delegate

class AppDelegate: NSObject, NSApplicationDelegate {
  private let reactNativeDelegate: ReactNativeDelegate
  let reactNativeFactory: RCTReactNativeFactory
  let launch = LaunchHandoff.take()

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
  let launch: LaunchHandoff

  func makeNSView(context: Context) -> NSView {
    factory.rootViewFactory.view(withModuleName: "LearntMac", initialProperties: launch.initialProperties)
  }

  func updateNSView(_ nsView: NSView, context: Context) {}
}
