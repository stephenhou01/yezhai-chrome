import Foundation
import CryptoKit
import Darwin

let fm = FileManager.default
let decoder = JSONDecoder()
let root = URL(fileURLWithPath:CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
let extensionID = "eafjanbmbhkipihmlkfifdaackbjbapc"
let expectedKey = "40590d1c17a8f87cba5853002a1910f252323901b6c7241e9d7bcf321e25e0c8"
let setup = CommandLine.arguments.dropFirst().first == "--setup"
struct Failure: Error {let reason:String}
func require(_ ok: Bool, _ message:String) throws {
    if !ok {throw Failure(reason:message)}
}
func sha(_ data:Data) -> String { SHA256.hash(data:data).map{String(format:"%02x",$0)}.joined() }
func readData(_ count:Int) throws -> Data {
    var data=Data()
    while data.count<count {
        let part=FileHandle.standardInput.readData(ofLength:count-data.count)
        try require(!part.isEmpty,"消息不完整")
        data.append(part)
    }
    return data
}
struct Config:Decodable {let target:String;let binding:String}
struct Message:Decodable {let op:String;let binding:String;let version:String;let header:String?;let signature:Data?;let files:String?}
struct Signed:Decodable {let id:String;let version:String;let digest:String;let `protocol`:Int}
struct Manifest:Decodable {let key:Data;let version:String;let manifest_version:Int}
struct Receipt:Codable {let binding:String;let hashes:[String:String]}
func number(_ version:String) throws -> UInt64 {
    let parts=version.components(separatedBy:".")
    try require(parts.count==3,"版本号无效")
    var result:UInt64=0
    for p in parts {
        guard let n=UInt16(p),String(n)==p else {throw Failure(reason:"版本号无效")}
        result=result*65536+UInt64(n)
    }
    return result
}
func validateManifest(_ data:Data) throws -> String {
    let m=try decoder.decode(Manifest.self,from:data)
    try require(m.manifest_version==3 && sha(m.key)==expectedKey,"插件身份不匹配")
    return m.version
}
func verifyDirectory(_ url:URL) throws {
    try require(url.standardizedFileURL.path==url.resolvingSymlinksInPath().path && url.path.hasPrefix(fm.homeDirectoryForCurrentUser.path+"/"),"安装目录不安全")
    let attrs=try fm.attributesOfItem(atPath:url.path)
    try require(attrs[.type] as? FileAttributeType == .typeDirectory && (attrs[.ownerAccountID] as? NSNumber)?.uint32Value==getuid(),"目录所有者不匹配")
}
func run() throws -> [String:Any] {
    try require(setup || CommandLine.arguments.dropFirst().first=="chrome-extension://"+extensionID+"/","调用来源不匹配")
    let prefix=try readData(4)
    let count=prefix.withUnsafeBytes{Int($0.loadUnaligned(as:UInt32.self).littleEndian)}
    try require(count>0 && count<=2100000,"更新请求过大")
    let msg=try decoder.decode(Message.self,from:readData(count))
    let config=try decoder.decode(Config.self,from:Data(contentsOf:root.appendingPathComponent("config.json")))
    try require(config.binding==msg.binding && UUID(uuidString:msg.binding) != nil,"插件没有绑定这个更新助手")
    let target=URL(fileURLWithPath:config.target,isDirectory:true)
    try verifyDirectory(target)
    let fd=open(root.appendingPathComponent("lock").path,O_CREAT|O_RDWR|O_NOFOLLOW,0o600)
    try require(fd>=0 && flock(fd,LOCK_EX|LOCK_NB)==0,"正在更新中")
    defer {close(fd)}
    let current=try validateManifest(Data(contentsOf:target.appendingPathComponent("manifest.json")))
    let running=try number(msg.version), prior=try number(current)
    // Chrome may still be running the previous worker after an on-disk update.
    // Such a client can confirm a signed install, but cannot overwrite it.
    let pendingReload = !setup && running < prior
    try require(current==msg.version || pendingReload,"磁盘版本已经变化，请在 Chrome 重新加载页摘")
    var installedHashes:[String:String]?
    if !setup {
        let receipt=try decoder.decode(Receipt.self,from:Data(contentsOf:target.appendingPathComponent("install-id.json")))
        try require(receipt.binding==msg.binding,"安装标记不匹配")
        if msg.op=="probe" && !pendingReload {return ["ok":true,"version":current]}
        try require(receipt.hashes["manifest.json"] != nil && receipt.hashes["worker.js"] != nil,"安装标记缺少插件文件")
        for (name,hash) in receipt.hashes {
            try require(!name.contains("/") && !name.hasPrefix("."),"安装标记有误")
            let data=try Data(contentsOf:target.appendingPathComponent(name))
            try require(sha(data)==hash,"检测到本机修改，已停止覆盖")
        }
        if msg.op=="probe" {
            // Older workers compare the probe's version to their own manifest.
            return ["ok":true,"version":msg.version,"installedVersion":current,"reloadRequired":true]
        }
        installedHashes=receipt.hashes
    }
    guard msg.op=="apply",let header=msg.header,let signature=msg.signature,let files=msg.files else {
        throw Failure(reason:"请提供完整更新包")
    }
    let pub=try P256.Signing.PublicKey(x963Representation:Data(base64Encoded:signingPoint)!)
    let sig=try P256.Signing.ECDSASignature(rawRepresentation:signature)
    try require(pub.isValidSignature(sig,for:Data(header.utf8)),"更新签名校验失败")
    let meta=try decoder.decode(Signed.self,from:Data(header.utf8))
    try require(meta.id==extensionID && meta.protocol==1 && meta.digest==sha(Data(files.utf8)),"更新内容校验失败")
    let next=try number(meta.version)
    if pendingReload {
        try require(next==prior,"磁盘版本已经变化，请在 Chrome 重新加载页摘")
    } else {
        try require(next>prior || (setup && next==prior),"不允许重复安装或降级")
    }
    let payload=try decoder.decode([String:Data].self,from:Data(files.utf8))
    try require(payload.count<=120 && ["manifest.json","worker.js","panel.html","panel.js","release.js","release-key.js"].allSatisfy{payload[$0] != nil},"缺少插件文件")
    let version=try validateManifest(payload["manifest.json"]!)
    try require(version==meta.version,"版本校验失败")
    var keys=Set<String>()
    for name in payload.keys {
        let allowed = name=="manifest.json" || name.range(of:"^[a-zA-Z0-9_-]{1,64}\\.(js|html|css|png)$",options:.regularExpression) != nil
        try require(allowed && keys.insert(name.lowercased()).inserted,"安装包文件名无效")
    }
    if pendingReload {
        try require(installedHashes==payload.mapValues{sha($0)},"已安装文件与签名包不一致，请检查安装目录")
        return ["ok":true,"version":current,"reloadRequired":true]
    }
    let backups=root.appendingPathComponent("backups",isDirectory:true)
    try fm.createDirectory(at:backups,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
    try verifyDirectory(backups)
    // Staging and installed files are on the same volume. One swap retains the previous directory.
    let previous=backups.appendingPathComponent(current+"-"+UUID().uuidString,isDirectory:true)
    try fm.createDirectory(at:previous,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    var swapped=false
    defer {if !swapped {try? fm.removeItem(at:previous)}}
    for (name,data) in payload {try data.write(to:previous.appendingPathComponent(name),options:.withoutOverwriting)}
    let receipt=Receipt(binding:msg.binding,hashes:payload.mapValues{sha($0)})
    try JSONEncoder().encode(receipt).write(to:previous.appendingPathComponent("install-id.json"))
    try require(renamex_np(previous.path,target.path,UInt32(RENAME_SWAP))==0,"无法原子替换目录，旧版已保留")
    swapped=true
    return ["ok":true,"version":meta.version,"backup":previous.lastPathComponent]
}
let response:[String:Any]
do {response=try run()}
catch let error as Failure {response=["ok":false,"error":error.reason]}
catch {response=["ok":false,"error":"安装文件校验或读写失败，旧版已保留"]}
let bytes=try JSONSerialization.data(withJSONObject:response)
var size=UInt32(bytes.count).littleEndian
FileHandle.standardOutput.write(Data(bytes:&size,count:4))
FileHandle.standardOutput.write(bytes)
