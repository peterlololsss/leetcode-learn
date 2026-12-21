#!/usr/bin/swift
import Foundation
import Security

guard let account = CommandLine.arguments.dropFirst().first,
      ["LEETCODE_SESSION", "LEETCODE_SESSION_CN"].contains(account) else {
    FileHandle.standardError.write(Data("Expected a supported Keychain account.\n".utf8))
    exit(2)
}
let data = FileHandle.standardInput.readDataToEndOfFile()
guard let value = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
      value.split(separator: ".").count == 3 else {
    FileHandle.standardError.write(Data("No usable LeetCode session arrived on the private input stream.\n".utf8))
    exit(1)
}
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "leetcode-learn",
    kSecAttrAccount as String: account,
]
let replacement: [String: Any] = [kSecValueData as String: Data(value.utf8)]
let status = SecItemUpdate(query as CFDictionary, replacement as CFDictionary)
if status == errSecItemNotFound {
    var addition = query
    addition[kSecValueData as String] = Data(value.utf8)
    guard SecItemAdd(addition as CFDictionary, nil) == errSecSuccess else {
        FileHandle.standardError.write(Data("Could not store the LeetCode session in Keychain.\n".utf8))
        exit(1)
    }
} else if status != errSecSuccess {
    FileHandle.standardError.write(Data("Could not update the LeetCode session in Keychain.\n".utf8))
    exit(1)
}
