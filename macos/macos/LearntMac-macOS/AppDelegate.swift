import Darwin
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
    WindowGroup("learnt") {
      LessonWindow { windowId in
        if let properties = appDelegate.properties {
          ReactNativeView(factory: appDelegate.reactNativeFactory, properties: properties, windowId: windowId)
        } else {
          ProgressView("Opening your library…")
        }
      }
      .frame(minWidth: 640, minHeight: 420)
    }
    .defaultSize(width: 1100, height: 720)
    .commands {
      CommandGroup(after: .appInfo) {
        Button("Settings…") {
          NotificationCenter.default.post(name: LearntLaunch.openSettings, object: nil)
        }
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
  private var focusObservers: [NSObjectProtocol] = []
  private var keyMonitor: Any?
  private var shortcuts: [String: [String: String]] = [:]
  private var capturingShortcut = Set<String>()
  fileprivate static let windowRoots = LessonWindowRoots<NSView, NSWindow>(window: { $0.window })
  private static let keyboardEvent = "LearntKeyboard"
  private static let focusEvent = "LearntWindowFocus"
  private static let appearanceKey = "learnt.deviceAppearance"

  override func supportedEvents() -> [String]! { [Self.openSettings.rawValue, Self.keyboardEvent, Self.focusEvent] }

  override func startObserving() {
    DispatchQueue.main.async { [weak self] in
      guard let self, self.keyMonitor == nil else { return }
      self.settingsObserver = NotificationCenter.default.addObserver(forName: Self.openSettings, object: nil, queue: .main) { [weak self] _ in
        guard let windowId = Self.windowRoots.id(for: NSApp.keyWindow) else { return }
        self?.sendEvent(withName: Self.openSettings.rawValue, body: ["windowId": windowId])
      }
      self.focusObservers = [
        (NSWindow.didBecomeKeyNotification, true),
        (NSWindow.didResignKeyNotification, false),
        (NSApplication.didBecomeActiveNotification, true),
        (NSApplication.willResignActiveNotification, false),
      ].map { name, focused in
        NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] event in
          let window = event.object as? NSWindow ?? NSApp.keyWindow
          guard let windowId = Self.windowRoots.id(for: window) else { return }
          self?.sendEvent(withName: Self.focusEvent, body: ["windowId": windowId, "focused": focused && NSApp.isActive])
        }
      }
      self.keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
        guard let self else { return event }
        return self.handleKey(event)
      }
    }
  }

  override func stopObserving() {
    DispatchQueue.main.async { [self] in
      if let settingsObserver { NotificationCenter.default.removeObserver(settingsObserver) }
      for observer in focusObservers { NotificationCenter.default.removeObserver(observer) }
      focusObservers.removeAll()
      if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
      settingsObserver = nil
      keyMonitor = nil
      capturingShortcut.removeAll()
    }
  }

  @objc(isWindowFocused:resolver:rejecter:)
  func isWindowFocused(_ windowId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      resolve(NSApp.isActive && Self.windowRoots.id(for: NSApp.keyWindow) == windowId)
    }
  }

  @objc(setShortcuts:values:)
  func setShortcuts(_ windowId: String, values: [String: String]) {
    DispatchQueue.main.async { self.shortcuts[windowId] = values.isEmpty ? nil : values }
  }

  @objc(captureShortcut:active:)
  func captureShortcut(_ windowId: String, active: Bool) {
    DispatchQueue.main.async {
      if active { self.capturingShortcut.insert(windowId) }
      else { self.capturingShortcut.remove(windowId) }
    }
  }

  private func handleKey(_ event: NSEvent) -> NSEvent? {
    guard let window = event.window, window == NSApp.keyWindow, window.sheetParent == nil,
          NSApp.modalWindow == nil, let windowId = Self.windowRoots.id(for: window) else { return event }
    let key = shortcutKey(event)
    if capturingShortcut.contains(windowId) {
      // Escape cancels. Tab also leaves capture and continues keyboard navigation.
      let tab = event.keyCode == 48 && key == nil
      let cancel = tab || event.keyCode == 53
      if !event.isARepeat {
        var body: [String: Any] = ["windowId": windowId]
        if cancel { body["cancel"] = true }
        else { body["key"] = key ?? "" }
        sendEvent(withName: Self.keyboardEvent, body: body)
      }
      return tab ? event : nil
    }
    guard let key, let action = shortcuts[windowId]?.first(where: { $0.value == key })?.key else { return event }
    if !event.isARepeat { sendEvent(withName: Self.keyboardEvent, body: ["windowId": windowId, "action": action]) }
    return nil
  }

  private func shortcutKey(_ event: NSEvent) -> String? {
    let modifiers = event.modifierFlags
    guard modifiers.contains(.command), !modifiers.contains(.control),
          let text = event.charactersIgnoringModifiers, text.count == 1,
          let ascii = text.first?.asciiValue, (33...126).contains(ascii) else { return nil }
    return "Mod+" + (modifiers.contains(.option) ? "Alt+" : "") +
      (modifiers.contains(.shift) ? "Shift+" : "") + text.uppercased()
  }

  @objc(readAppearance:rejecter:)
  func readAppearance(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(UserDefaults.standard.string(forKey: Self.appearanceKey))
  }

  @objc(writeAppearance:)
  func writeAppearance(_ json: String) {
    UserDefaults.standard.set(json, forKey: Self.appearanceKey)
  }

  @objc(readPracticeCacheLimit:rejecter:)
  func readPracticeCacheLimit(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    resolve(UserDefaults.standard.integer(forKey: "learnt.practiceCacheLimitMB"))
  }

  @objc(writePracticeCacheLimit:resolver:rejecter:)
  func writePracticeCacheLimit(_ limit: NSNumber, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    UserDefaults.standard.set(limit.intValue, forKey: "learnt.practiceCacheLimitMB")
    resolve(nil)
  }

  private func offlineFile(_ name: String) throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    let directory = support.appendingPathComponent(Bundle.main.bundleIdentifier ?? "dev.learnt.mac", isDirectory: true)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    return directory.appendingPathComponent(name)
  }

  private func offlineContents(_ file: URL) throws -> String? {
    do {
      return try String(contentsOf: file, encoding: .utf8)
    } catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError {
      return nil
    }
  }

  @objc(saveLessonPack:filename:json:resolver:rejecter:)
  func saveLessonPack(_ windowId: String, filename: String, json: String,
                      resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.windows.first(where: { Self.windowRoots.id(for: $0) == windowId }) else {
        reject("E_PACK_EXPORT", "The window that opened this export has closed.", nil)
        return
      }
      let panel = NSSavePanel()
      panel.title = "Save lesson pack"
      panel.nameFieldStringValue = filename
      panel.allowedContentTypes = [.json]
      panel.isExtensionHidden = false
      panel.canCreateDirectories = true
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let destination = panel.url else {
          resolve(false)
          return
        }
        do {
          try Data(json.utf8).write(to: destination, options: .atomic)
          resolve(true)
        } catch {
          reject("E_PACK_EXPORT", "Could not save the lesson pack.", error)
        }
      }
    }
  }

  @objc(readPractice:rejecter:)
  func readPractice(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      resolve(try offlineContents(offlineFile("offline-practice.json")))
    } catch {
      reject("E_PRACTICE", "Could not open the practice downloads.", error)
    }
  }

  @objc(writePractice:expected:resolver:rejecter:)
  func writePractice(_ json: String, expected: String?, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    writeOfflineFile("offline-practice.json", json: json, expected: expected, resolve: resolve, reject: reject)
  }

  @objc(readRecentLessons:rejecter:)
  func readRecentLessons(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      resolve(try offlineContents(offlineFile("recent-lessons.json")))
    } catch {
      reject("E_RECENT_LESSONS", "Could not open saved lessons.", error)
    }
  }

  @objc(writeRecentLessons:expected:resolver:rejecter:)
  func writeRecentLessons(_ json: String, expected: String?, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    writeOfflineFile("recent-lessons.json", json: json, expected: expected, resolve: resolve, reject: reject)
  }

  @objc(readHomeQuestions:rejecter:)
  func readHomeQuestions(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      resolve(try offlineContents(offlineFile("home-questions.json")))
    } catch {
      reject("E_HOME_QUESTIONS", "Could not open saved Home questions.", error)
    }
  }

  @objc(writeHomeQuestions:expected:resolver:rejecter:)
  func writeHomeQuestions(_ json: String, expected: String?, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    writeOfflineFile("home-questions.json", json: json, expected: expected, resolve: resolve, reject: reject)
  }

  private func writeOfflineFile(_ name: String, json: String, expected: String?,
                                resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    do {
      let file = try offlineFile(name)
      let lock = Darwin.open(file.path + ".lock", O_CREAT | O_RDWR, 0o600)
      guard lock >= 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
      defer { Darwin.close(lock) }
      guard flock(lock, LOCK_EX) == 0 else { throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno)) }
      guard try offlineContents(file) == expected else {
        resolve(false)
        return
      }
      try Data(json.utf8).write(to: file, options: .atomic)
      resolve(true)
    } catch {
      reject("E_OFFLINE_STORAGE", "Could not save offline data.", error)
    }
  }

  fileprivate static var browserSessions: [String: String] = [:]
  fileprivate static var originalOrigin: String?
  fileprivate static var restoredWebData = WKWebsiteDataStore.nonPersistent()
  private static var handoff: LaunchHandoff?
  private static var restoredLibrary: (owner: String, host: PackagedHost, origin: String?)?

  static func configure(_ launch: LaunchHandoff) {
    handoff = launch
  }

  @objc(takeToken:rejecter:)
  func takeToken(resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    let token = Self.handoff?.launchToken
    Self.handoff?.launchToken = nil
    resolve(token)
  }
  @objc(setBrowserSession:hostUrl:resolver:rejecter:)
  func setBrowserSession(_ token: String, hostUrl: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      if Self.originalOrigin == nil { Self.originalOrigin = hostUrl }
      guard hostUrl == Self.originalOrigin || hostUrl == Self.restoredLibrary?.origin else {
        reject("E_BACKUP", "This separate library has closed.", nil)
        return
      }
      Self.browserSessions[hostUrl] = token
      resolve(nil)
    }
  }

  @objc(exportLibrary:windowId:resolver:rejecter:)
  func exportLibrary(_ hostUrl: String, windowId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.windows.first(where: { Self.windowRoots.id(for: $0) == windowId }),
            let token = Self.browserSessions[hostUrl], let origin = URL(string: hostUrl),
            origin.scheme == "http", origin.host == "127.0.0.1" || origin.host == "localhost",
            origin.port != nil, (origin.path.isEmpty || origin.path == "/"), origin.user == nil, origin.password == nil,
            origin.query == nil, origin.fragment == nil else {
        reject("E_EXPORT", "Open Settings in a connected learnt window.", nil)
        return
      }
      let panel = NSSavePanel()
      panel.title = "Export learnt library"
      panel.nameFieldStringValue = "learnt-library.zip"
      panel.canCreateDirectories = true
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let destination = panel.url else { resolve(nil); return }
        var request = URLRequest(url: origin.appendingPathComponent("api/v1/library/data/export"))
        request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
        URLSession.shared.downloadTask(with: request) { file, response, error in
          guard error == nil, let file, let response = response as? HTTPURLResponse,
                response.statusCode == 200, response.mimeType == "application/zip" else {
            reject("E_EXPORT", "Could not export the library. Check that the Mac host is reachable and its images are available.", error)
            return
          }
          do {
            let fm = FileManager.default
            if fm.fileExists(atPath: destination.path) {
              let staging = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: destination, create: true)
              defer { try? fm.removeItem(at: staging) }
              let replacement = staging.appendingPathComponent(destination.lastPathComponent)
              try fm.copyItem(at: file, to: replacement)
              _ = try fm.replaceItemAt(destination, withItemAt: replacement)
            } else {
              try fm.moveItem(at: file, to: destination)
            }
            resolve(destination.path)
          } catch {
            reject("E_EXPORT", "Could not save the library export at the selected location.", error)
          }
        }.resume()
      }
    }
  }

  @objc(choosePersonalBackup:resolver:rejecter:)
  func choosePersonalBackup(_ save: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.keyWindow else {
        reject("E_BACKUP", "Open Settings in the learnt window and try again.", nil)
        return
      }
      let panel: NSSavePanel
      if save {
        let savePanel = NSSavePanel()
        savePanel.title = "Save personal backup"
        savePanel.message = "This personal backup contains private learning history and saved library settings."
        let date = Date.now.formatted(.iso8601.year().month().day().dateSeparator(.dash))
        savePanel.nameFieldStringValue = "Learnt Library \(date).learntbackup"
        savePanel.canCreateDirectories = true
        panel = savePanel
      } else {
        let openPanel = NSOpenPanel()
        openPanel.title = "Choose a personal backup"
        openPanel.canChooseDirectories = false
        openPanel.treatsFilePackagesAsDirectories = false
        openPanel.allowsMultipleSelection = false
        openPanel.resolvesAliases = false
        panel = openPanel
      }
      panel.allowedContentTypes = [UTType(exportedAs: "dev.learnt.personal-backup", conformingTo: .package)]
      panel.isExtensionHidden = false
      panel.beginSheetModal(for: window) { result in resolve(result == .OK ? panel.url?.path : nil) }
    }
  }

  @objc(chooseLessonPack:maxBytes:resolver:rejecter:)
  func chooseLessonPack(_ windowId: String, maxBytes: NSNumber, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.keyWindow, Self.windowRoots.id(for: window) == windowId else {
        reject("E_PACK_FILE", "Use Import lesson pack in the active learnt window.", nil)
        return
      }
      let panel = NSOpenPanel()
      panel.title = "Choose a private lesson pack"
      panel.allowedContentTypes = [.json]
      panel.canChooseDirectories = false
      panel.allowsMultipleSelection = false
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let file = panel.url else { resolve(nil); return }
        DispatchQueue.global(qos: .userInitiated).async {
          let scoped = file.startAccessingSecurityScopedResource()
          defer { if scoped { file.stopAccessingSecurityScopedResource() } }
          do {
            guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
              reject("E_PACK_FILE", "Choose a JSON lesson pack file.", nil)
              return
            }
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            let limit = maxBytes.intValue
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            guard data.count <= limit else {
              reject("E_PACK_FILE", "Lesson pack files must be 512 KB or smaller.", nil)
              return
            }
            guard let json = String(data: data, encoding: .utf8) else {
              reject("E_PACK_FILE", "This file could not be read as a JSON lesson pack.", nil)
              return
            }
            resolve(json)
          } catch {
            reject("E_PACK_FILE", "Could not read the selected lesson pack file.", error)
          }
        }
      }
    }
  }

  @objc(startRestoredLibrary:windowId:resolver:rejecter:)
  func startRestoredLibrary(_ dataDir: String, windowId: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard Self.windowRoots.isOpen(windowId) else {
        reject("E_BACKUP", "The window that opened this backup has closed.", nil)
        return
      }
      guard Self.restoredLibrary == nil else {
        reject("E_BACKUP", "A separate library is already open in learnt.", nil)
        return
      }
      guard let resources = Bundle.main.resourceURL,
            let release = Bundle.main.object(forInfoDictionaryKey: "LearntPackageRelease") as? String else {
        reject("E_BACKUP", "The packaged Mac app is required to open a separate library.", nil)
        return
      }
      let host = PackagedHost()
      Self.restoredLibrary = (windowId, host, nil)
      host.start(resources: resources, release: release, dataDir: dataDir) { reply in
        guard Self.restoredLibrary?.host === host else {
          reject("E_BACKUP", "This separate library has closed.", nil)
          return
        }
        guard let reply, reply.release == release, let url = reply.hostUrl, let token = reply.token else {
          _ = Self.stopRestoredHost(owner: windowId) {}
          reject("E_BACKUP", reply?.error ?? "Could not start the restored library.", nil)
          return
        }
        Self.restoredLibrary?.origin = url
        resolve(["hostUrl": url, "token": token])
      }
    }
  }

  @objc(closeRestoredLibrary:resolver:rejecter:)
  func closeRestoredLibrary(_ windowId: String, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      if !Self.stopRestoredHost(owner: windowId, completion: { resolve(nil) }) { resolve(nil) }
    }
  }

  @objc(savePromptCollection:filename:json:resolver:rejecter:)
  func savePromptCollection(_ windowId: String, filename: String, json: String,
                            resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.windows.first(where: { Self.windowRoots.id(for: $0) == windowId }) else {
        reject("E_PROMPT_DOWNLOAD", "The window that opened this download has closed.", nil)
        return
      }
      let panel = NSSavePanel()
      panel.title = "Save teaching prompts"
      panel.nameFieldStringValue = filename
      panel.allowedContentTypes = [.json]
      panel.isExtensionHidden = false
      panel.canCreateDirectories = true
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let destination = panel.url else { resolve(false); return }
        do {
          try Data(json.utf8).write(to: destination, options: .atomic)
          resolve(true)
        } catch {
          reject("E_PROMPT_DOWNLOAD", "Could not save the teaching prompts.", error)
        }
      }
    }
  }

  @objc(choosePromptCollection:maxBytes:resolver:rejecter:)
  func choosePromptCollection(_ windowId: String, maxBytes: Int,
                              resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let window = NSApp.windows.first(where: { Self.windowRoots.id(for: $0) == windowId }) else {
        reject("E_PROMPT_IMPORT", "The window that opened this import has closed.", nil)
        return
      }
      let panel = NSOpenPanel()
      panel.title = "Import teaching prompts"
      panel.canChooseFiles = true
      panel.canChooseDirectories = false
      panel.allowsMultipleSelection = false
      panel.allowedContentTypes = [.json]
      panel.beginSheetModal(for: window) { result in
        guard result == .OK, let source = panel.url else { resolve(nil); return }
        do {
          let info = try source.resourceValues(forKeys: [.isRegularFileKey])
          guard info.isRegularFile == true else {
            reject("E_PROMPT_IMPORT", "Choose a JSON prompt file.", nil)
            return
          }
          let file = try FileHandle(forReadingFrom: source)
          defer { try? file.close() }
          let data = try file.read(upToCount: maxBytes + 1) ?? Data()
          guard data.count <= maxBytes else {
            reject("E_PROMPT_IMPORT", "Choose a prompt export of 250 KB or smaller.", nil)
            return
          }
          guard let json = String(data: data, encoding: .utf8) else {
            reject("E_PROMPT_IMPORT", "Choose a UTF-8 JSON prompt file.", nil)
            return
          }
          resolve(json)
        } catch {
          reject("E_PROMPT_IMPORT", "Could not read the prompt file.", error)
        }
      }
    }
  }

  fileprivate static func stopRestoredHost(owner: String? = nil, completion: @escaping () -> Void) -> Bool {
    guard let library = restoredLibrary, owner == nil || owner == library.owner else { return false }
    restoredLibrary = nil
    browserSessions = browserSessions.filter { $0.key == originalOrigin }
    restoredWebData = WKWebsiteDataStore.nonPersistent()
    return library.host.stop(completion: completion)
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

  @objc var deviceAppearance: NSDictionary? {
    didSet { if ready { publishAppearance() } }
  }

  @objc var request: NSDictionary? {
    didSet { openClassroom() }
  }

  private var lastShortcut = 0
  @objc var shortcut: NSDictionary? {
    didSet {
      guard let shortcut, let id = shortcut["id"] as? Int, id > lastShortcut else { return }
      lastShortcut = id
      guard ready, allowed(web?.url), web?.url?.path == "/",
            let action = shortcut["action"] as? String, ["equation", "ask"].contains(action),
            let json = jsonString(["action": action]) else { return }
      web?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('learnt:mac-shortcut', {detail: " + json + "}));")
    }
  }

  private func jsonString(_ value: Any) -> String? {
    guard JSONSerialization.isValidJSONObject(value),
          let data = try? JSONSerialization.data(withJSONObject: value) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  private func appearanceScript() -> String? {
    guard let deviceAppearance, let json = jsonString(deviceAppearance) else { return nil }
    return "window.learntMacAppearance = " + json + ";"
  }

  private func publishAppearance() {
    guard allowed(web?.url), web?.url?.path == "/", let script = appearanceScript() else { return }
    web?.evaluateJavaScript(script + "window.dispatchEvent(new Event('learnt:mac-appearance'));")
  }

  private func openClassroom() {
    guard let request, let rawOrigin = request["hostUrl"] as? String,
          let origin = URL(string: rawOrigin), origin.scheme == "http",
          origin.host == "127.0.0.1" || origin.host == "localhost",
          origin.port != nil, (origin.path.isEmpty || origin.path == "/"), origin.user == nil, origin.password == nil,
          origin.query == nil, origin.fragment == nil,
          let lesson = request["lessonId"] as? String,
          let windowId = request["windowId"] as? String, let uuid = UUID(uuidString: windowId),
          let credential = LearntLaunch.browserSessions[rawOrigin] else { return }
    if web != nil {
      if ready { publishRequest() }
      return
    }
    var url = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
    url.path = "/auth/embedded"
    var query = [URLQueryItem(name: "lesson", value: lesson)]
    if let attemptId = request["attemptId"] as? String {
      query.append(URLQueryItem(name: "attempt", value: attemptId))
    } else if let source = request["notebookSource"] as? [String: Any],
       let messageId = source["messageId"] as? String,
       let sequence = source["canvasSequence"] as? Int {
      query.append(URLQueryItem(name: "message", value: messageId))
      query.append(URLQueryItem(name: "at", value: String(sequence)))
    } else if let question = request["question"] as? [String: Any],
       let id = question["questionId"] as? String,
       let version = question["questionVersion"] as? Int {
      query.append(URLQueryItem(name: "question", value: id))
      query.append(URLQueryItem(name: "version", value: String(version)))
    }
    url.queryItems = query
    // URLComponents leaves "+" as it is, and the host reads that as a space.
    url.percentEncodedQuery = url.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
    guard let endpoint = url.url else { return }
    self.origin = origin
    var navigation = URLRequest(url: endpoint)
    navigation.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization")

    let configuration = WKWebViewConfiguration()
    if rawOrigin != LearntLaunch.originalOrigin {
      configuration.websiteDataStore = LearntLaunch.restoredWebData
    }
    let viewId = "macview_" + uuid.uuidString.lowercased()
    let script = """
      if (location.origin === '\(origin.absoluteString)' && new URLSearchParams(location.search).get('mac') === '1') {
        window.learntMacViewId = '\(viewId)';
      }
      """
    configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    let view = WKWebView(frame: .zero, configuration: configuration)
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
      "objectId": request["objectId"] as? String ?? "",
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
    publishAppearance()
    publishRequest()
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    // Markdown links open only on a user click. Keep the classroom web view on its loopback origin.
    if action.targetFrame == nil, action.navigationType == .linkActivated,
       let url = action.request.url, !allowed(url),
       let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
       let host = url.host, !host.isEmpty, url.user == nil, url.password == nil {
      NSWorkspace.shared.open(url)
      return decisionHandler(.cancel)
    }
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
  private var windowCloseObserver: NSObjectProtocol?

  override init() {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory
    super.init()
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    windowCloseObserver = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { event in
      guard let id = LearntLaunch.windowRoots.close(event.object as? NSWindow) else { return }
      _ = LearntLaunch.stopRestoredHost(owner: id) {}
    }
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
      // Only the packaged app's default library is an unambiguous offline launch.
      // Explicit and restored libraries must establish their own host identity first.
      let process = ProcessInfo.processInfo
      let defaultLibrary = process.environment["LEARNT_DATA_DIR"] == nil && !process.arguments.contains("--data-dir")
      self?.configure(handoff, defaultPackagedLibrary: defaultLibrary)
    }
  }

  private func configure(_ launch: LaunchHandoff, defaultPackagedLibrary: Bool = false) {
    LearntLaunch.configure(launch)
    var initial = launch.initialProperties
    initial["defaultPackagedLibrary"] = defaultPackagedLibrary
    initial["personalBackupAvailable"] = Bundle.main.object(forInfoDictionaryKey: "LearntPackageRelease") != nil
    properties = initial
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    var waiting = true
    let finish = {
      guard waiting else { return }
      waiting = false
      sender.reply(toApplicationShouldTerminate: true)
    }
    let hosts = DispatchGroup()
    hosts.enter()
    if packagedHost?.stop(completion: { hosts.leave() }) != true { hosts.leave() }
    hosts.enter()
    if !LearntLaunch.stopRestoredHost(completion: { hosts.leave() }) { hosts.leave() }
    if hosts.wait(timeout: .now()) == .success { return .terminateNow }
    hosts.notify(queue: .main, execute: finish)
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
  let windowId: String

  func makeNSView(context: Context) -> NSView {
    var initial = properties
    initial["windowId"] = windowId
    let root = factory.rootViewFactory.view(withModuleName: "LearntMac", initialProperties: initial)
    LearntLaunch.windowRoots.register(root, id: windowId)
    return root
  }

  func updateNSView(_ nsView: NSView, context: Context) {}
}
