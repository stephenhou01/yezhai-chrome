// Chrome Native Messaging, one length-prefixed request per process. No network or shell.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

internal static class WindowsHost {
    const string Extension = "eafjanbmbhkipihmlkfifdaackbjbapc";
    const string KeyHash = "40590d1c17a8f87cba5853002a1910f252323901b6c7241e9d7bcf321e25e0c8";
    const string Receipt = "install-id.json";
    const int MaxRequest = 2100000;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = MaxRequest, RecursionLimit = 16 };
    static readonly string Root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
    static readonly string Backups = Path.Combine(Root, "backups");
    static readonly string Journal = Path.Combine(Root, "pending.txt");
    static readonly string[] Required = { "manifest.json", "worker.js", "panel.html", "panel.js",
        "release.js", "release-key.js", "updater.js", "installer.js", "upgrade-ui.js" };

    class Failure : Exception { public Failure(string message) : base(message) {} }
    static void Check(bool ok, string message) { if (!ok) throw new Failure(message); }
    static string Hash(byte[] bytes) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
    static Dictionary<string, string> Fields(string s) { return Json.Deserialize<Dictionary<string, string>>(s); }
    static Version VersionOf(string text) {
        Check(Regex.IsMatch(text, @"\A(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}\z"), "版本号无效");
        Version v = new Version(text);
        Check(v.Major <= 65535 && v.Minor <= 65535 && v.Build <= 65535 && v > new Version(0,0,0), "版本号无效");
        return v;
    }
    static Version Manifest(byte[] bytes) {
        var m = Json.DeserializeObject(Utf8.GetString(bytes)) as Dictionary<string, object>;
        Check(Equals(m["manifest_version"], 3) && Hash(Convert.FromBase64String((string)m["key"])) == KeyHash, "插件身份不匹配");
        return VersionOf((string)m["version"]);
    }
    static void Regular(string path, bool directory) {
        var mask = FileAttributes.ReparsePoint | FileAttributes.Directory;
        Check((File.GetAttributes(path) & mask) == (directory ? FileAttributes.Directory : 0), "请勿使用链接、联接点或特殊文件");
    }
    static void CheckPath(string path) {
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        if (String.IsNullOrEmpty(home)) home = Environment.GetEnvironmentVariable("USERPROFILE");
        Check(!String.IsNullOrEmpty(home) && Regex.IsMatch(home, @"\A[A-Za-z]:\\.+") && Path.GetFullPath(home) == home
            && Path.GetFullPath(path) == path && path.StartsWith(home.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)
            && Path.GetPathRoot(path) == Path.GetPathRoot(Root) && !path.Substring(2).Contains(":"), "仅支持当前用户目录内的本地路径");
        for (var dir = new DirectoryInfo(path); dir != null; dir = dir.Parent) Regular(dir.FullName, true);
    }
    static void CheckName(string name) {
        Check(name == "manifest.json" || (Regex.IsMatch(name, @"\A[a-zA-Z0-9_-]{1,64}\.(js|html|css|png)\z")
            && !Regex.IsMatch(name, @"\A(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])\.", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)),
            "安装包包含无效的 Windows 文件名");
    }
    static string ReadText(string path, int max) {
        Regular(path, false);
        Check(new FileInfo(path).Length <= max, "配置文件过大");
        return File.ReadAllText(path, Utf8);
    }
    // The publisher signs a sorted, compact map of file names to base64. Reconstruct it
    // on every probe, so changing either local code or the receipt cannot bless a new tree.
    static SortedDictionary<string, string> Snapshot(string target, bool setup) {
        CheckPath(target);
        var files = new SortedDictionary<string, string>(StringComparer.Ordinal);
        long size = 0;
        foreach (string file in Directory.EnumerateFileSystemEntries(target)) {
            Regular(file, false);
            string name = Path.GetFileName(file);
            if (name == Receipt && !setup) continue;
            CheckName(name);
            size += new FileInfo(file).Length;
            Check(size <= 1700000 && files.Count < 120, "目录超出插件大小限制");
            files.Add(name, Convert.ToBase64String(File.ReadAllBytes(file)));
        }
        Check(files.ContainsKey("manifest.json") && files.ContainsKey("worker.js") && files.ContainsKey("panel.html"), "请选择完整的插件副本");
        return files;
    }
    static Version Verify(string header, string signature, string files) {
        Check(header.Length <= 2048 && signature.Length == 88 && files.Length <= 1700000, "更新包大小无效");
        using (var key = CngKey.Import(Convert.FromBase64String(ReleaseKey.Blob), CngKeyBlobFormat.EccPublicBlob))
        using (var verifier = new ECDsaCng(key))
        using (var sha = SHA256.Create()) {
            Check(verifier.VerifyHash(sha.ComputeHash(Utf8.GetBytes(header)), Convert.FromBase64String(signature)), "更新签名校验失败");
        }
        var meta = Json.DeserializeObject(header) as Dictionary<string, object>;
        Check(Equals(meta["id"], Extension) && Equals(meta["protocol"], 1), "更新协议或插件身份不匹配");
        Check(meta.ContainsKey("windowsUpdater") && Equals(meta["windowsUpdater"], 1), "此版本不支持 Windows 更新助手");
        Check(Equals(meta["digest"], Hash(Utf8.GetBytes(files))), "文件与签名包不一致，已停止覆盖");
        return VersionOf((string)meta["version"]);
    }
    static Version Inspect(string target, string binding, bool setup) {
        var current = Snapshot(target, setup);
        var version = Manifest(Convert.FromBase64String(current["manifest.json"]));
        if (!setup) {
            var receipt = Fields(ReadText(Path.Combine(target, Receipt), 16384));
            Check(receipt["binding"] == binding, "安装目录绑定不匹配");
            Check(Verify(receipt["header"], receipt["signature"], Json.Serialize(current)) == version, "安装版本不匹配");
        }
        return version;
    }
    static void Recover(string target) {
        if (!File.Exists(Journal)) return;
        string name = ReadText(Journal, 128);
        Check(Regex.IsMatch(name, @"\A[0-9.]+-[0-9a-f]{32}\z"), "请检查备份记录");
        string old = Path.Combine(Backups, name);
        if (!Directory.Exists(target)) {
            CheckPath(old);
            Directory.Move(old, target);
        }
        // If the second move finished, the signed installation will be checked below.
        File.Delete(Journal);
    }
    static object Apply(Dictionary<string, string> request, string target, string binding, Version current, bool setup) {
        string header = request["header"], signature = request["signature"], body = request["files"];
        var next = Verify(header, signature, body);
        Check(next > current || (setup && next == current), "不允许重复安装或降级");
        var files = Fields(body);
        Check(files.Count <= 120 && Required.All(files.ContainsKey), "更新包缺少必要模块");
        Check(files.Keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() == files.Count, "文件名大小写冲突");
        foreach (string name in files.Keys) CheckName(name);
        Check(Manifest(Convert.FromBase64String(files["manifest.json"])) == next, "更新版本不匹配");

        string nameTag = current + "-" + Guid.NewGuid().ToString("N");
        string previous = Path.Combine(Backups, nameTag);
        string stage = Path.Combine(Root, "stage-" + nameTag);
        Directory.CreateDirectory(stage);
        CheckPath(stage);
        try {
            foreach (var file in files) {
                using (var stream = new FileStream(Path.Combine(stage, file.Key), FileMode.CreateNew, FileAccess.Write))
                using (var writer = new BinaryWriter(stream)) writer.Write(Convert.FromBase64String(file.Value));
            }
            File.WriteAllText(Path.Combine(stage, Receipt), Json.Serialize(new { binding, header, signature }), Utf8);
            Check(Inspect(stage, binding, false) == next, "暂存校验失败");
            Check(Inspect(target, binding, setup) == current, "安装目录已变化");
            // Same-volume moves. Persist the backup name first in case the process exits between moves.
            using (var stream = new FileStream(Journal, FileMode.CreateNew, FileAccess.Write)) {
                byte[] bytes = Utf8.GetBytes(nameTag);
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
            }
            try {
                Directory.Move(target, previous);
                Directory.Move(stage, target);
            } catch (IOException) {
                Recover(target);
                throw new Failure("文件被占用或无法替换，旧版已保留。请关闭占用程序后重试。");
            } catch (UnauthorizedAccessException) {
                Recover(target);
                throw new Failure("目录不可写，旧版已保留。请检查权限。");
            }
            File.Delete(Journal);
            return new { ok = true, version = next.ToString(), backup = nameTag };
        } finally {
            if (Directory.Exists(stage)) {
                CheckPath(stage);
                foreach (string file in files.Keys.Concat(new[] { Receipt })) File.Delete(Path.Combine(stage, file));
                Directory.Delete(stage);
            }
        }
    }
    static object Run(string[] args) {
        bool setup = args.Length == 1 && args[0] == "--setup";
        Check(setup || (args.Length > 0 && args[0] == "chrome-extension://" + Extension + "/"), "调用来源不匹配");
        var input = new BinaryReader(Console.OpenStandardInput());
        int length = input.ReadInt32();
        Check(length > 0 && length <= MaxRequest, "请求长度无效");
        byte[] data = input.ReadBytes(length);
        Check(data.Length == length, "消息不完整");
        var request = Fields(Utf8.GetString(data));
        CheckPath(Root);
        using (var mutex = new FileStream(Path.Combine(Root, "lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {
            var config = Fields(ReadText(Path.Combine(Root, "config.json"), 16384));
            string target = config["target"], binding = config["binding"];
            Guid id;
            Check(Guid.TryParseExact(binding, "D", out id) && binding == request["binding"], "更新助手未绑定");
            CheckPath(Path.GetDirectoryName(target));
            Check(Path.GetFullPath(target) == target && !target.StartsWith(Root + "\\", StringComparison.OrdinalIgnoreCase)
                && !Root.StartsWith(target + "\\", StringComparison.OrdinalIgnoreCase) && !target.Equals(Root, StringComparison.OrdinalIgnoreCase), "安装路径无效");
            Directory.CreateDirectory(Backups);
            CheckPath(Backups);
            Recover(target);
            Version current = Inspect(target, binding, setup), running = VersionOf(request["version"]);
            if (!setup && request["op"] == "probe")
                return new { ok = true, version = current.ToString(), installedVersion = current.ToString(), reloadRequired = current != running };
            Check(request["op"] == "apply" && current == running, "请先在 Chrome 重新加载页摘");
            return Apply(request, target, binding, current, setup);
        }
    }
    static void Main(string[] args) {
        object result;
        try { result = Run(args); }
        catch (Failure e) { result = new { ok = false, error = e.Message }; }
        catch (Exception) { result = new { ok = false, error = "校验或读写失败。请检查文件占用、安装目录和备份。" }; }
        var bytes = Utf8.GetBytes(Json.Serialize(result));
        using (var output = new BinaryWriter(Console.OpenStandardOutput())) {
            output.Write(bytes.Length);
            output.Write(bytes);
        }
    }
}
