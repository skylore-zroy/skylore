// Draft v1. The shared manifest is bundled by the host, never supplied by a peer.
import Foundation
import CoreFoundation

public struct ManagementCursor: Codable, Equatable, Sendable {
    public let instanceId: String
    public let seq: UInt64
    public init(instanceId: String, seq: UInt64) {
        self.instanceId = instanceId
        self.seq = seq
    }

    public enum Action: Sendable { case apply, duplicate, resync }
    // Compare the complete stream before any local filtering by project.
    public func action(for next: Self) -> Action {
        guard instanceId == next.instanceId else { return .resync }
        guard next.seq > seq else { return .duplicate }
        return next.seq - seq == 1 ? .apply : .resync
    }
}

// Swift-facing boundary only. A receipt confirms a command, never model work.
public protocol MainService: Sendable {
    func handle(_ request: ManagementContract.Request) async throws -> ManagementContract.Reply
    func subscribe(_ cursor: ManagementCursor?) async throws -> AsyncThrowingStream<ManagementContract.Event, Error>
    func awaitRelease(operationId: String) async throws
}

public struct ManagementContract: Sendable {
    public enum Invalid: Error { case version, size, malformed, shape(String), scope, evidence }
    public struct Request: Sendable {
        public let body: Data
        public let op: String
        public let requestId: String
        fileprivate init(_ body: Data, _ op: String, _ id: String) {
            self.body = body; self.op = op; self.requestId = id
        }
    }
    public struct Reply: Sendable {
        public let body: Data
        public let isError: Bool
        fileprivate init(_ body: Data, _ error: Bool) { self.body = body; self.isError = error }
    }
    public struct Event: Sendable {
        public let body: Data
        public let kind: String
        public let cursor: ManagementCursor
        fileprivate init(_ body: Data, _ kind: String, _ cursor: ManagementCursor) {
            self.body = body; self.kind = kind; self.cursor = cursor
        }
    }
    private struct Manifest: Decodable, Sendable {
        struct Operation: Decodable, Sendable { let input, output: String; let write: Bool }
        let protocolRev: Int
        let operations: [String: Operation]
        let events: [String: String]
        let records: [String: [String: String]]
        let enums: [String: [String]]
    }
    private let spec: Manifest
    private typealias Object = [String: Any]
    public init(manifest: Data) throws {
        spec = try JSONDecoder().decode(Manifest.self, from: manifest)
        guard spec.protocolRev == 1 else { throw Invalid.version }
    }

    // Four-byte big-endian length, then exactly one UTF-8 body. A stream
    // reader checks the header before allocating its buffer.
    public static func bodyLength(_ header: Data) throws -> Int {
        guard header.count == 4 else { throw Invalid.size }
        let size = header.reduce(0) { ($0 << 8) | Int($1) }
        guard (1...1048576).contains(size) else { throw Invalid.size }
        return size
    }
    public static func frame(_ body: Data) throws -> Data {
        guard (1...1048576).contains(body.count) else { throw Invalid.size }
        var size = UInt32(body.count).bigEndian
        return withUnsafeBytes(of: &size) { Data($0) } + body
    }
    private func object(_ body: Data) throws -> Object {
        guard (1...1048576).contains(body.count) else { throw Invalid.size }
        guard String(data: body, encoding: .utf8) != nil, !body.contains(0),
              let obj = try JSONSerialization.jsonObject(with: body) as? Object else { throw Invalid.malformed }
        guard integer(obj["v"]) == 1 else { throw Invalid.version }
        return obj
    }
    private func boolean(_ x: Any?) -> Bool {
        guard let n = x as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }
    private func integer(_ x: Any?) -> UInt64? {
        guard let n = x as? NSNumber, !boolean(n), let v = UInt64(n.stringValue),
              v <= 9_007_199_254_740_991 else { return nil }
        return v
    }
    private func hash(_ x: Any) -> Bool {
        guard let s = x as? String else { return false }
        return s.utf8.count == 64 && s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private func check(_ value: Any, _ type: String) throws {
        if type.first == "[", type.last == "]" {
            guard let array = value as? [Any] else { throw Invalid.shape(type) }
            let item = String(type.dropFirst().dropLast())
            for v in array { try check(v, item) }
            return
        }
        if let fields = spec.records[type] {
            guard let obj = value as? Object else { throw Invalid.shape(type) }
            var unknown = Set(obj.keys)
            for (name, subtype) in fields {
                let optional = name.hasSuffix("?")
                let key = optional ? String(name.dropLast()) : name
                if let v = obj[key] {
                    try check(v, subtype)
                    unknown.remove(key)
                } else if !optional { throw Invalid.shape(key) }
            }
            guard unknown.isEmpty else { throw Invalid.shape(type) }
            try semantics(obj, type)
            return
        }
        let valid: Bool
        switch type {
        case "id":
            valid = (value as? String).map { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !$0.utf8.contains(0) } ?? false
        case "hash": valid = hash(value)
        case "uint": valid = integer(value) != nil
        case "revision": valid = integer(value) != nil || hash(value)
        case "bool": valid = boolean(value)
        case "commitment": valid = boolean(value) || value as? String == "unknown"
        case "object": valid = value is Object
        default: valid = spec.enums[type]?.contains(value as? String ?? "") == true
        }
        if !valid { throw Invalid.shape(type) }
    }
    private func semantics(_ obj: Object, _ type: String) throws {
        switch type {
        case "Attempt":
            let state = obj["state"] as? String
            if state == "delivered" && obj["turnId"] == nil { throw Invalid.evidence }
            if ["sending", "sent", "retry_wait"].contains(state) && obj["turnId"] != nil { throw Invalid.evidence }
            if (state == "retry_wait") != (obj["retryAt"] != nil) { throw Invalid.evidence }
        case "Command":
            if obj["committed"] as? Bool != true && obj["deliveryId"] != nil { throw Invalid.evidence }
        case "Stopped":
            guard obj["released"] as? Bool == true else { throw Invalid.evidence }
        case "Choice":
            let create = obj["action"] as? String == "create"
            let context = obj["contextMode"] as? String
            guard create == (context != nil), create == (obj["sessionId"] == nil),
                  (context == "handoff") == (obj["references"] != nil),
                  (context == "inherit") == (obj["sourceSessionId"] != nil),
                  (context == "inherit") == (obj["throughTurnId"] != nil) else { throw Invalid.scope }
        default: break
        }
    }

    public func request(_ body: Data) throws -> Request {
        let q = try object(body)
        try check(q, "Request")
        guard q["type"] as? String == "request", let id = q["requestId"] as? String,
              let op = q["op"] as? String, let rule = spec.operations[op],
              let payload = q["payload"] as? Object else { throw Invalid.malformed }
        try check(payload, rule.input)
        guard rule.write == (q["commandId"] != nil),
              !rule.write || q["instanceId"] != nil,
              q["workerEpoch"] == nil || q["projectId"] != nil else { throw Invalid.scope }
        if op == "task.command" || op.hasPrefix("sessions.") {
            guard q["projectId"] != nil, !rule.write || q["workerEpoch"] != nil else { throw Invalid.scope }
        }
        // The existing v2 Host remains responsible for validating the inner action and authorization.
        if op == "task.command" {
            guard integer(payload["v"]) == 2, payload["type"] as? String == "command",
                  payload["projectId"] as? String == q["projectId"] as? String,
                  payload["commandId"] as? String == q["commandId"] as? String else { throw Invalid.scope }
        }
        return Request(body, op, id)
    }

    public func reply(_ body: Data, to request: Request) throws -> Reply {
        let q = try object(request.body), r = try object(body)
        guard r["requestId"] as? String == request.requestId,
              r["commandId"] as? String == q["commandId"] as? String else { throw Invalid.scope }
        if r["type"] as? String == "error" {
            try check(r, "Error")
            return Reply(body, true)
        }
        try check(r, "Receipt")
        guard r["type"] as? String == "receipt", let rule = spec.operations[request.op],
              let data = r["data"] as? Object, let payload = q["payload"] as? Object,
              q["instanceId"] == nil || q["instanceId"] as? String == r["instanceId"] as? String,
              q["projectId"] as? String == r["projectId"] as? String,
              q["workerEpoch"] == nil || integer(q["workerEpoch"]) == integer(r["workerEpoch"])
        else { throw Invalid.scope }
        try check(data, rule.output)
        if let cursor = data["cursor"] as? Object, cursor["instanceId"] as? String != r["instanceId"] as? String {
            throw Invalid.scope
        }
        if rule.output == "Command" {
            let target = request.op == "command.read" ? payload : q
            guard data["commandId"] as? String == target["commandId"] as? String else { throw Invalid.scope }
        }
        if request.op.hasPrefix("sessions."), payload["memberId"] as? String != data["memberId"] as? String {
            throw Invalid.scope
        }
        return Reply(body, false)
    }

    public func event(_ body: Data) throws -> Event {
        let e = try object(body)
        try check(e, "Event")
        guard e["type"] as? String == "event", let kind = e["kind"] as? String,
              let shape = spec.events[kind], let data = e["data"] as? Object,
              let seq = integer(e["seq"]), seq > 0,
              let instance = e["instanceId"] as? String else { throw Invalid.malformed }
        let scoped = !kind.hasPrefix("runtime.")
        for key in ["projectId", "workerEpoch", "projectRev"] where scoped != (e[key] != nil) {
            throw Invalid.scope
        }
        try check(data, shape)
        if kind == "project.state" {
            guard data["projectId"] as? String == e["projectId"] as? String,
                  integer(data["workerEpoch"]) == integer(e["workerEpoch"]),
                  integer(data["projectRev"]) == integer(e["projectRev"]) else { throw Invalid.scope }
        }
        return Event(body, kind, ManagementCursor(instanceId: instance, seq: seq))
    }
}
