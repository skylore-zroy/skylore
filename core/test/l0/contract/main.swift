import Foundation

// Synthetic fixtures only. This test has no MainService implementation.
typealias Object = [String: Any]
func bytes(_ obj: Object) throws -> Data { try JSONSerialization.data(withJSONObject: obj) }
func changed(_ obj: Object, _ key: String, _ value: Any?) -> Object {
    var result = obj
    result[key] = value
    return result
}
func reject<T>(_ label: String, _ body: () throws -> T) {
    do {
        _ = try body()
        fatalError("Unexpected approval: " + label)
    } catch {}
}

let manifest = try Data(contentsOf: URL(fileURLWithPath: "protocol/l0-management.v1.json"))
let contract = try ManagementContract(manifest: manifest)
let doc = try JSONSerialization.jsonObject(with: manifest) as! Object
let examples = doc["examples"] as! Object
let read = examples["commandRead"] as! [String: Object]
let query = try contract.request(bytes(read["request"]!))
let receipt = read["receipt"]!
let info = receipt["data"] as! Object
let delivery = info["deliveryId"] as! String
let result = try contract.reply(bytes(receipt), to: query)
precondition(!result.isError && info["committed"] as? Bool == true && info["turnId"] == nil)
for bad in [["turnId": "t"], ["state": "started"], ["commandId": "c2"], ["committed": "unknown"]] {
    let data = info.merging(bad) { _, new in new }
    reject("unrelated or unfounded read receipt") {
        try contract.reply(bytes(changed(receipt, "data", data)), to: query)
    }
}
for key in ["commandId", "credential", "permission", "approval", "viewId"] {
    reject("read with extra fields") { try contract.request(bytes(changed(read["request"]!, key, "unexpected"))) }
}
let write = examples["taskCommand"] as! [String: Object]
let envelope = write["request"]!
let submitted = try contract.request(bytes(envelope))
let committed = try contract.reply(bytes(write["receipt"]!), to: submitted)
let unresolved = try contract.reply(bytes(write["error"]!), to: submitted)
precondition(!committed.isError && unresolved.isError)
for key in ["commandId", "instanceId", "projectId", "workerEpoch"] {
    reject("unscoped mutation") { try contract.request(bytes(changed(envelope, key, nil))) }
    reject("mismatched receipt") { try contract.reply(bytes(changed(write["receipt"]!, key, nil)), to: submitted) }
}
for key in ["commandId", "projectId"] {
    let inner = changed(envelope["payload"] as! Object, key, "other")
    reject("mismatched v2 scope") { try contract.request(bytes(changed(envelope, "payload", inner))) }
}
reject("invalid bool") { try contract.reply(bytes(changed(write["error"]!, "retryable", 1)), to: submitted) }
reject("unsupported op") { try contract.request(bytes(changed(envelope, "op", "anything"))) }
reject("protocol version") { try contract.request(bytes(changed(envelope, "v", true))) }
let status = examples["statusRead"] as! [String: Object]
let statusQuery = try contract.request(bytes(status["request"]!))
_ = try contract.reply(bytes(status["receipt"]!), to: statusQuery)
let rows = examples["events"] as! [Object]
var cursor = ManagementCursor(instanceId: "main1", seq: 0)
for row in rows {
    let event = try contract.event(bytes(row))
    precondition(cursor.action(for: event.cursor) == .apply)
    cursor = event.cursor
    precondition(cursor.action(for: event.cursor) == .duplicate)
    let data = row["data"] as! Object
    precondition(data["deliveryId"] as? String == delivery)
    precondition(data["sessionId"] as? String == "s1" && data["routeRev"] as? Int == 4)
    reject("missing project epoch") { try contract.event(bytes(changed(row, "workerEpoch", nil))) }
    reject("payload leak") { try contract.event(bytes(changed(row, "data", changed(data, "text", "body")))) }
}
precondition(cursor.action(for: .init(instanceId: "main2", seq: 6)) == .resync)
precondition(cursor.action(for: .init(instanceId: "main1", seq: 7)) == .resync)
let sent = rows[0], delivered = rows[1]
reject("sent is not accepted") {
    try contract.event(bytes(changed(sent, "data", changed(sent["data"] as! Object, "turnId", "t"))))
}
reject("no native evidence") {
    try contract.event(bytes(changed(delivered, "data", changed(delivered["data"] as! Object, "turnId", nil))))
}
reject("unsafe integer") { try contract.event(bytes(changed(sent, "seq", 9_007_199_254_740_992))) }
let switchEvent = examples["sessionChanged"] as! Object
_ = try contract.event(bytes(switchEvent))
let binding = switchEvent["data"] as! Object
let pinned = (binding["pinnedAttempts"] as! [Object])[0]
precondition(binding["sessionId"] as? String == "s2" && pinned["sessionId"] as? String == "s1")
let v2 = changed(sent["data"] as! Object, "routeRev", String(repeating:"a", count:64))
_ = try contract.event(bytes(changed(sent, "data", v2)))
reject("invalid route") {
    try contract.event(bytes(changed(sent, "data", changed(v2, "routeRev", -1))))
}
let frame = try ManagementContract.frame(submitted.body)
let length = try ManagementContract.bodyLength(frame.prefix(4))
precondition(length == submitted.body.count && frame.dropFirst(4) == submitted.body)
reject("oversized frame") { try ManagementContract.bodyLength(Data([0, 16, 0, 1])) }
reject("zero length") { try ManagementContract.bodyLength(Data([0, 0, 0, 0])) }
reject("partial prefix") { try ManagementContract.bodyLength(Data([0, 0, 0])) }
print("PASS management-v1 draft")
