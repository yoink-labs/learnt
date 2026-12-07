import Foundation

/// Starts the embedded launcher and keeps its lifetime pipe open while the app runs.
final class PackagedHost {
  struct Reply: Decodable {
    let hostUrl: String?
    let token: String?
    let release: String?
    let error: String?
  }

  private let process = Process()
  private let input = Pipe()
  private let output = Pipe()
  private var running = false
  private let readQueue = DispatchQueue(label: "learnt.packaged-host")

  func start(resources: URL, release: String, dataDir: String? = nil, completion: @escaping (Reply?) -> Void) {
    process.executableURL = resources.deletingLastPathComponent()
      .appendingPathComponent("Helpers/node")
    process.currentDirectoryURL = resources
    process.arguments = [resources.appendingPathComponent("learnt.mjs").path, "--packaged-host", release]
    // Finder supplies no developer environment. Use the same minimal environment from a shell.
    var environment = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"]
    if let directory = ProcessInfo.processInfo.environment["LEARNT_DATA_DIR"] {
      environment["LEARNT_DATA_DIR"] = directory
    }
    if let catalogURL = ProcessInfo.processInfo.environment["LEARNT_CATALOG_URL"] {
      environment["LEARNT_CATALOG_URL"] = catalogURL
    }
    let args = ProcessInfo.processInfo.arguments
    if let index = args.firstIndex(of: "--data-dir"), args.indices.contains(index + 1) {
      environment["LEARNT_DATA_DIR"] = args[index + 1]
    }
    if let dataDir { environment["LEARNT_DATA_DIR"] = dataDir }
    process.environment = environment
    process.standardInput = input
    process.standardOutput = output
    process.standardError = FileHandle.nullDevice
    do {
      try process.run()
    } catch {
      completion(nil)
      return
    }
    running = true
    let reader = output.fileHandleForReading
    readQueue.async {
      var line = Data()
      var reply: Reply?
      do {
        while line.count < 4096, let byte = try reader.read(upToCount: 1), !byte.isEmpty {
          if byte.first == 10 {
            reply = try JSONDecoder().decode(Reply.self, from: line)
            break
          }
          line.append(byte)
        }
      } catch {
        // AppKit presents the same startup error for a malformed or missing reply.
      }
      let result = reply
      DispatchQueue.main.async { completion(result) }
    }
  }

  /// EOF releases this app's lease. The helper closes stdout after releasing it,
  /// or after the host has closed its library if this was the final lease.
  func stop(completion: @escaping () -> Void) -> Bool {
    guard running else { return false }
    running = false
    try? input.fileHandleForWriting.close()
    let reader = output.fileHandleForReading
    readQueue.async {
      _ = try? reader.readToEnd()
      DispatchQueue.main.async { completion() }
    }
    return true
  }
}
