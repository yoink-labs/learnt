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
  let launchToken: String?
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
    if let launchToken { props["launchToken"] = launchToken }
    if let lessonId { props["lessonId"] = lessonId }
    if let launchFileError { props["launchError"] = launchFileError }
    return props
  }
}

/// Reads and deletes a launch file written by the launcher (host/src/launchFile.ts).
enum LaunchFile {
  struct Contents: Decodable {
    let hostUrl: String
    let token: String
    let lessonId: String?
  }

  struct Refused: Error {
    let message: String
  }

  /// The real home folder (NSHomeDirectory() is the sandbox container).
  static var launchDir: String {
    let home = getpwuid(getuid()).flatMap { String(validatingCString: $0.pointee.pw_dir) } ?? NSHomeDirectory()
    return home + "/Library/Application Support/learnt/launch"
  }

  static func take(path: String) -> Result<Contents, Refused> {
    let refuse = { (why: String) in Result<Contents, Refused>.failure(Refused(message: "Refused the launch file: \(why). Open learnt from its launcher again.")) }
    let dir = launchDir
    let url = URL(fileURLWithPath: path).standardizedFileURL
    guard url.deletingLastPathComponent().path == dir, url.lastPathComponent.hasPrefix("native-") else {
      return refuse("it is not in \(dir)")
    }
    var dirInfo = stat()
    guard lstat(dir, &dirInfo) == 0, (dirInfo.st_mode & S_IFMT) == S_IFDIR, dirInfo.st_uid == getuid(),
      (dirInfo.st_mode & 0o077) == 0
    else { return refuse("its folder is not private to you") }
    // O_NOFOLLOW: never read through a symlink planted at that name.
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW)
    guard fd >= 0 else { return refuse("it can't be opened (already used or expired?)") }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid(),
      (info.st_mode & 0o077) == 0, info.st_size > 0, info.st_size < 4096
    else {
      unlink(url.path)
      return refuse("it is not a private file of yours")
    }
    let data = FileHandle(fileDescriptor: fd, closeOnDealloc: false).readDataToEndOfFile()
    // Single use: gone before the token is used.
    unlink(url.path)
    guard let contents = try? JSONDecoder().decode(Contents.self, from: data) else { return refuse("it is malformed") }
    return .success(contents)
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
