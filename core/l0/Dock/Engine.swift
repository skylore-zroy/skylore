import AppKit

struct ClientError: Error, Sendable {
    let code: String

    init(_ code: String) {
        self.code = code.range(of: "^[A-Z][A-Z0-9_]{0,63}$", options: .regularExpression) != nil ? code : "RPC_ERROR"
    }

    var message: String {
        switch code {
        case "OFFLINE", "NOT_RUNNING", "NO_INSTANCE": return "暂时无法连接后台。"
        case "STALE_REVISION", "BINDING_CHANGED", "OWNER_CHANGED", "STALE_PREVIEW", "PREVIEW_CHANGED":
            return "项目或会话已更新，请重新读取并预览。"
        case "RECONCILE_REQUIRED": return "有一项操作需要先核实，请保留原任务记录。"
        case "HANDOVER_REQUIRED": return "请先停止原执行端，再打开此项目。"
        case "STORE_MISSING": return "项目记录缺失。请恢复原来的 .skylore 目录，再打开项目。"
        case "PROJECT_CHANGED", "PROJECT_MISMATCH": return "项目目录或记录已被替换。请核对原目录和备份。"
        case "MODE_MISMATCH": return "测试环境和本地连接的运行目录必须分开。"
        case "STOPPING": return "后台正在退出。"
        case "BUSY", "THREAD_ACTIVE", "WRITER_BUSY": return "目标正在使用中，请稍后重新核对。"
        case "UNSUPPORTED_CAPABILITY": return "当前连接不支持此操作。"
        case "NOT_AUTHORIZED": return "当前连接没有执行此操作的权限。"
        case "INVALID_REPLY": return "未能确认操作结果，请先刷新状态。"
        default: return "操作未完成（\(code)）。"
        }
    }
}

private struct Reply<Value: Decodable>: Decodable {
    let ok: Bool
    let data: Value?
    let error: String?
}

struct Engine: Sendable {
    let node, root: URL
    let environment: [String: String]
    let background, fixture: Bool

    init(node: String, root: String, arguments: [String], environment: [String: String]) throws {
        guard node.hasPrefix("/"), root.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: node)
        else { throw ClientError("INVALID_ENGINE") }
        self.node = URL(fileURLWithPath: node)
        self.root = URL(fileURLWithPath: root, isDirectory: true)
        background = arguments.contains("--background")
        fixture = arguments.contains("--fixture")
        var env = environment
        // A direct app launch must isolate the service from the invoking
        // conversation just as the CLI's platform launcher does.
        for key in ["SKYLORE_CONVERSATION_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID"] {
            env.removeValue(forKey: key)
        }
        if let index = arguments.firstIndex(of: "--home") {
            guard arguments.indices.contains(index + 1), !arguments[index + 1].isEmpty,
                  !arguments[index + 1].hasPrefix("-") else { throw ClientError("INVALID_HOME") }
            env["SKYLORE_HOME"] = URL(fileURLWithPath: arguments[index + 1], isDirectory: true).standardizedFileURL.path
        }
        guard !fixture || env["SKYLORE_HOME"]?.isEmpty == false else { throw ClientError("TEST_HOME_REQUIRED") }
        self.environment = env
    }

    func process(_ path: String, _ arguments: [String]) -> Process {
        let child = Process()
        child.executableURL = node
        child.currentDirectoryURL = root
        child.environment = environment
        child.arguments = [root.appendingPathComponent(path).path] + arguments
        child.standardError = FileHandle.nullDevice
        return child
    }

    // Always run the short-lived CLI on a background queue. No shell, automatic
    // start, write replay or request body is ever sent to logs.
    func call<Input: Encodable, Output: Decodable>(_ op: String, _ payload: Input,
                                                   project: String? = nil) throws -> Output {
        let json = String(decoding: try JSONEncoder().encode(payload), as: UTF8.self)
        var args = (fixture ? ["--fixture"] : []) + ["--no-start", "rpc", op, json]
        if let project { args.append(project) }
        let client = process("l0/cli.mjs", args)
        let pipe = Pipe()
        client.standardOutput = pipe
        client.standardInput = FileHandle.nullDevice
        try client.run()
        let output = pipe.fileHandleForReading.readDataToEndOfFile()
        client.waitUntilExit()
        guard let reply = try? JSONDecoder().decode(Reply<Output>.self, from: output) else {
            throw ClientError("INVALID_REPLY")
        }
        guard reply.ok, let data = reply.data else { throw ClientError(reply.error ?? "INVALID_REPLY") }
        return data
    }

    func rpc<Input: Encodable & Sendable, Output: Decodable & Sendable>(
        _ op: String, _ payload: Input, project: String? = nil
    ) async throws -> Output {
        try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                continuation.resume(with: Result { try call(op, payload, project: project) })
            }
        }
    }
}

// .terminateLater can leave AppKit in a modal loop. Process callbacks must
// reach that loop even when the management window has already been closed.
private func onApplicationLoop(_ perform: @escaping @Sendable @MainActor () -> Void) {
    RunLoop.main.perform(inModes: [.default, .modalPanel, .eventTracking]) {
        MainActor.assumeIsolated { perform() }
    }
}

@MainActor
final class Daemon {
    private let engine: Engine
    private let input = Pipe()
    private var child: Process?
    private var stopping = false
    private var sentQuit = false
    private(set) var ownsInstance = false
    var ready: () -> Void = {}
    var ended: (Int32) -> Void = { _ in }

    init(_ engine: Engine) { self.engine = engine }

    func start() throws {
        let process = engine.process("src/l0/daemon.js", ["--dock"] + (engine.fixture ? ["--fixture"] : []))
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { [weak self] process in
            onApplicationLoop {
                guard let self else { return }
                self.ownsInstance = false
                self.child = nil
                self.ended(process.terminationStatus)
            }
        }
        try process.run()
        child = process

        // Losing a concurrent cold start produces EOF without READY. In that
        // case no call, especially runtime.quit, may reach the incumbent.
        DispatchQueue.global().async { [weak self] in
            let reader = output.fileHandleForReading
            if reader.readData(ofLength: 6) == Data("READY\n".utf8) {
                onApplicationLoop {
                    guard let self, self.child?.isRunning == true else { return }
                    self.ownsInstance = true
                    if self.stopping { self.sendQuit() }
                    else { self.ready() }
                }
            }
            while !reader.availableData.isEmpty {}
        }
    }

    // A receipt acknowledges the request. Only actual child exit releases
    // AppKit. Closing our own stdin pipe is the daemon's orderly EOF path.
    func requestExit() -> Bool {
        guard child != nil else { return false }
        if stopping { return true }
        stopping = true
        if ownsInstance { sendQuit() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 12) { [weak self] in
            onApplicationLoop { self?.closeIfRunning() }
        }
        return true
    }

    private func sendQuit() {
        guard !sentQuit, child?.isRunning == true else { return }
        sentQuit = true
        DispatchQueue.global(qos: .userInitiated).async { [engine, weak self] in
            do {
                let _: Empty = try engine.call("runtime.quit", ["source": "dock"])
            } catch {
                onApplicationLoop { self?.closeIfRunning() }
            }
        }
    }

    private func closeIfRunning() {
        if child?.isRunning == true { try? input.fileHandleForWriting.close() }
    }
}
