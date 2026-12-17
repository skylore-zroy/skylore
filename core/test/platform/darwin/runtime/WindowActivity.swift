
// Included only in the isolated window target. The CLI cannot cold-start
// a replacement daemon. Progress must come from the original Dock owner.
private struct WindowTask: Decodable, Sendable {
    struct Step: Decodable { let kind, state: String }
    struct Run: Decodable { let attemptId: String }
    // A submitted review has no verdict until its reviewer finishes.
    struct Review: Decodable { let verdict: String? }
    let taskId, phase: String
    let steps: [Step], attempts: [Run], reviews: [Review]
}

extension DockApp {
    private func submitBeforeClose(_ engine: Engine, _ project: String) async throws -> WindowTask {
        let taskID = try await Task.detached {
            struct Receipt: Decodable {
                struct Payload: Decodable { let taskId: String, committed: Bool }
                let ok: Bool, data: Payload
            }
            guard let home = engine.environment["SKYLORE_HOME"], engine.fixture else {
                throw ClientError("UNSAFE_TEST")
            }
            let client = engine.process("l0/cli.mjs", ["--home", home, "--fixture", "--no-start",
                "--id", "window-work", "task", project, "完成离线窗口验证"])
            let pipe = Pipe()
            client.standardInput = FileHandle.nullDevice
            client.standardOutput = pipe
            try client.run()
            let bytes = pipe.fileHandleForReading.readDataToEndOfFile()
            client.waitUntilExit()
            guard client.terminationStatus == 0, let reply = try? JSONDecoder().decode(Receipt.self, from: bytes),
                  reply.ok, reply.data.committed else { throw ClientError("SUBMIT_FAILED") }
            return reply.data.taskId
        }.value
        let before: WindowTask = try await engine.rpc("task.read", ["taskId": taskID], project: project)
        try check(before.taskId == taskID && before.phase != "delivery_ready", "TASK_PENDING_BEFORE_CLOSE")
        return before
    }

    private func verifyClosedProgress(_ engine: Engine, _ project: String, _ before: WindowTask) async throws {
        let limit = Date().addingTimeInterval(20)
        repeat {
            guard window?.isVisible == false, timer == nil else { throw ClientError("WINDOW_REOPENED") }
            let now: WindowTask = try await engine.rpc("task.read", ["taskId": before.taskId], project: project)
            if now.phase == "delivery_ready" {
                try check(now.taskId == before.taskId && now.attempts.count == 7 &&
                          now.attempts.count > before.attempts.count &&
                          now.steps.allSatisfy { $0.state == "succeeded" } &&
                          now.steps.filter { $0.kind == "delivery" }.count == 1 &&
                          now.reviews.map({ $0.verdict }) == ["pass"] && window?.isVisible == false && timer == nil,
                          "CLOSED_TASK_REVIEW_AND_DELIVERY")
                return
            }
            try await Task.sleep(for: .milliseconds(150))
        } while Date() < limit
        throw ClientError("TASK_NOT_DELIVERED")
    }
}
