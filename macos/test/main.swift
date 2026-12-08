import Foundation
import SwiftUI

// Exercise the app's real consumer without starting AppKit or contacting a host.
let fm = FileManager.default
let directory = URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent(UUID().uuidString)
try fm.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
defer { try? fm.removeItem(at: directory) }
let file = directory.appendingPathComponent("native-test.json")
let data = Data(#"{"hostUrl":"http://127.0.0.1:8765","token":"fixture"}"#.utf8)
try data.write(to: file)
precondition(chmod(file.path, 0o600) == 0)
func take() -> LaunchFile.Contents? {
  try? LaunchFile.take(path: file.path, directoryPath: directory.path).get()
}
let alias = directory.appendingPathComponent("other")
try fm.linkItem(at: file, to: alias)
precondition(take() == nil)
try fm.removeItem(at: alias)
precondition(take()?.token == "fixture")
precondition(!fm.fileExists(atPath: file.path) && take() == nil)
try data.write(to: alias)
try fm.createSymbolicLink(at: file, withDestinationURL: alias)
precondition(take() == nil && fm.fileExists(atPath: alias.path))
try fm.removeItem(at: file)
precondition(mkfifo(file.path, 0o600) == 0)
precondition(take() == nil)


// Exercise the same write to the scene binding used when a window appears.
var firstID = ""
initializeWindowID(Binding(get: { firstID }, set: { firstID = $0 }))
precondition(UUID(uuidString: firstID) != nil)
var restoredID = firstID
initializeWindowID(Binding(get: { restoredID }, set: { _ in preconditionFailure("A restored scene must retain its ID") }))
precondition(restoredID == firstID)
var secondID = ""
initializeWindowID(Binding(get: { secondID }, set: { secondID = $0 }))
precondition(UUID(uuidString: secondID) != nil && secondID != firstID)

// A pending copy can finish after the closed window's React root is still retained.
final class TestWindow {}
final class TestRoot {
  let window: TestWindow
  init(_ window: TestWindow) { self.window = window }
}
let roots = LessonWindowRoots<TestRoot, TestWindow>(window: { $0.window })
let owner = TestRoot(TestWindow())
let sibling = TestRoot(TestWindow())
roots.register(owner, id: firstID)
roots.register(sibling, id: secondID)
let canStartAfterCopy = { roots.isOpen(firstID) }
precondition(canStartAfterCopy())
precondition(roots.close(owner.window) == firstID)
precondition(roots.id(for: owner.window) == nil && !canStartAfterCopy())
precondition(roots.id(for: sibling.window) == secondID && roots.isOpen(secondID))
