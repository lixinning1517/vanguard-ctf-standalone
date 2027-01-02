using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class BrokerNative
{
    public const uint PIPE_ACCESS_DUPLEX = 0x00000003;
    public const uint FILE_FLAG_OVERLAPPED = 0x40000000;
    public const uint FILE_FLAG_FIRST_PIPE_INSTANCE = 0x00080000;
    public const uint PIPE_TYPE_BYTE = 0x00000000;
    public const uint PIPE_READMODE_BYTE = 0x00000000;
    public const uint PIPE_WAIT = 0x00000000;
    public const uint PIPE_REJECT_REMOTE_CLIENTS = 0x00000008;
    public const uint PIPE_UNLIMITED_INSTANCES = 32;

    public const uint PROCESS_QUERY_INFORMATION = 0x0400;
    public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    public const uint PROCESS_VM_READ = 0x0010;
    public const uint TOKEN_QUERY = 0x0008;
    public const uint DACL_SECURITY_INFORMATION = 0x00000004;
    public const uint STILL_ACTIVE = 259;

    public const uint SC_MANAGER_CONNECT = 0x0001;
    public const uint SERVICE_QUERY_CONFIG = 0x0001;
    public const uint SERVICE_QUERY_STATUS = 0x0004;
    public const uint SC_STATUS_PROCESS_INFO = 0;
    public const uint SERVICE_RUNNING = 0x00000004;

    [StructLayout(LayoutKind.Sequential)]
    public struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        public int bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_BASIC_INFORMATION
    {
        public IntPtr Reserved1;
        public IntPtr PebBaseAddress;
        public IntPtr Reserved2_0;
        public IntPtr Reserved2_1;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct UNICODE_STRING
    {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SERVICE_STATUS_PROCESS
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
        public uint dwProcessId;
        public uint dwServiceFlags;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct QUERY_SERVICE_CONFIG
    {
        public uint dwServiceType;
        public uint dwStartType;
        public uint dwErrorControl;
        public string lpBinaryPathName;
        public string lpLoadOrderGroup;
        public uint dwTagId;
        public string lpDependencies;
        public string lpServiceStartName;
        public string lpDisplayName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern SafePipeHandle CreateNamedPipeW(
        string lpName,
        uint dwOpenMode,
        uint dwPipeMode,
        uint nMaxInstances,
        uint nOutBufferSize,
        uint nInBufferSize,
        uint nDefaultTimeOut,
        ref SECURITY_ATTRIBUTES lpSecurityAttributes);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(
        string StringSecurityDescriptor,
        uint StringSDRevision,
        out IntPtr SecurityDescriptor,
        out uint SecurityDescriptorSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetNamedPipeServerProcessId(SafePipeHandle Pipe, out uint ServerProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetNamedPipeClientProcessId(SafePipeHandle Pipe, out uint ClientProcessId);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool ImpersonateNamedPipeClient(SafePipeHandle hNamedPipe);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool RevertToSelf();

    [DllImport("kernel32.dll")]
    public static extern IntPtr GetCurrentThread();

    [DllImport("kernel32.dll")]
    public static extern IntPtr GetCurrentProcess();

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool OpenThreadToken(IntPtr ThreadHandle, uint DesiredAccess, bool OpenAsSelf, out IntPtr TokenHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool QueryFullProcessImageNameW(IntPtr hProcess, uint dwFlags, StringBuilder lpExeName, ref uint lpdwSize);

    [DllImport("ntdll.dll")]
    public static extern int NtQueryInformationProcess(
        IntPtr processHandle,
        int processInformationClass,
        ref PROCESS_BASIC_INFORMATION processInformation,
        int processInformationLength,
        out int returnLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool ReadProcessMemory(
        IntPtr hProcess,
        IntPtr lpBaseAddress,
        byte[] lpBuffer,
        int dwSize,
        out IntPtr lpNumberOfBytesRead);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetKernelObjectSecurity(
        IntPtr Handle,
        uint RequestedInformation,
        byte[] pSecurityDescriptor,
        uint nLength,
        out uint lpnLengthNeeded);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool SetKernelObjectSecurity(
        IntPtr Handle,
        uint SecurityInformation,
        byte[] pSecurityDescriptor);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr OpenSCManagerW(string machineName, string databaseName, uint dwAccess);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr OpenServiceW(IntPtr hSCManager, string lpServiceName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool CloseServiceHandle(IntPtr hSCObject);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool QueryServiceStatusEx(
        IntPtr hService,
        uint InfoLevel,
        IntPtr lpBuffer,
        uint cbBufSize,
        out uint pcbBytesNeeded);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool QueryServiceConfigW(
        IntPtr hService,
        IntPtr lpServiceConfig,
        uint cbBufSize,
        out uint pcbBytesNeeded);
}

internal sealed class BrokerException : Exception
{
    public readonly string Code;
    public readonly int StatusCode;

    public BrokerException(string message, string code, int statusCode)
        : base(message)
    {
        Code = code;
        StatusCode = statusCode;
    }
}

internal sealed class ExactKeyScrubber
{
    readonly string raw;
    readonly List<string> patterns = new List<string>();
    readonly string replacement;
    string pending = "";

    public ExactKeyScrubber(string apiKey, string replacementText)
    {
        raw = apiKey ?? "";
        replacement = replacementText ?? "<redacted>";
        if (raw.Length > 0)
        {
            string escaped = EscapeJsonInner(raw);
            if (!string.Equals(escaped, raw, StringComparison.Ordinal))
            {
                patterns.Add(escaped);
            }
            patterns.Add(raw);
        }
    }

    static string EscapeJsonInner(string s)
    {
        var ser = new JavaScriptSerializer();
        string quoted = ser.Serialize(s);
        if (quoted != null && quoted.Length >= 2 && quoted[0] == '"' && quoted[quoted.Length - 1] == '"')
        {
            return quoted.Substring(1, quoted.Length - 2);
        }
        return s;
    }

    void DrainComplete(string input, out string emitted, out string rest)
    {
        rest = input ?? "";
        var sb = new StringBuilder();
        while (rest.Length > 0 && patterns.Count > 0)
        {
            int bestIndex = -1;
            string bestPat = "";
            for (int i = 0; i < patterns.Count; i++)
            {
                string pat = patterns[i];
                int idx = rest.IndexOf(pat, StringComparison.Ordinal);
                if (idx != -1 && (bestIndex == -1 || idx < bestIndex || (idx == bestIndex && pat.Length > bestPat.Length)))
                {
                    bestIndex = idx;
                    bestPat = pat;
                }
            }
            if (bestIndex == -1) break;
            sb.Append(rest.Substring(0, bestIndex));
            sb.Append(replacement);
            rest = rest.Substring(bestIndex + bestPat.Length);
        }
        emitted = sb.ToString();
    }

    int LongestPrefixSuffix(string text)
    {
        int keep = 0;
        for (int i = 0; i < patterns.Count; i++)
        {
            string pat = patterns[i];
            int maxLen = Math.Min(text.Length, pat.Length - 1);
            for (int len = maxLen; len > keep; len--)
            {
                if (pat.StartsWith(text.Substring(text.Length - len), StringComparison.Ordinal))
                {
                    keep = len;
                    break;
                }
            }
        }
        return keep;
    }

    public string Scrub(string value)
    {
        if (string.IsNullOrEmpty(value) || patterns.Count == 0) return value ?? "";
        string emitted;
        string rest;
        DrainComplete(value, out emitted, out rest);
        return emitted + rest;
    }

    public string Push(string chunk)
    {
        if (string.IsNullOrEmpty(chunk)) return "";
        if (patterns.Count == 0) return chunk;
        string emitted;
        string rest;
        DrainComplete(pending + chunk, out emitted, out rest);
        int keep = LongestPrefixSuffix(rest);
        if (keep == 0)
        {
            pending = "";
            return emitted + rest;
        }
        string safe = rest.Substring(0, rest.Length - keep);
        pending = rest.Substring(rest.Length - keep);
        return emitted + safe;
    }

    public string Flush()
    {
        if (string.IsNullOrEmpty(pending)) return "";
        string tail = pending;
        pending = "";
        return Scrub(tail);
    }
}

internal static class SecurityChecks
{
    public const string ServiceName = "CustCtfKeyBroker";
    public const string ServiceAccountName = "NT SERVICE\\CustCtfKeyBroker";
    public const string PipeName = "CustCtfKeyBrokerV1";
    public const string FullPipePath = "\\\\.\\pipe\\CustCtfKeyBrokerV1";
    public const string ClientExeName = "CUSTCTF.exe";
    public const string BrokerExeName = "CustCtfKeyBroker.exe";

    static readonly SecurityIdentifier BuiltinUsersSid = new SecurityIdentifier(WellKnownSidType.BuiltinUsersSid, null);
    static readonly SecurityIdentifier AuthenticatedUsersSid = new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null);
    static readonly SecurityIdentifier EveryoneSid = new SecurityIdentifier(WellKnownSidType.WorldSid, null);
    static readonly SecurityIdentifier InteractiveSid = new SecurityIdentifier(WellKnownSidType.InteractiveSid, null);
    static readonly SecurityIdentifier NetworkSid = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
    static readonly SecurityIdentifier AnonymousSid = new SecurityIdentifier(WellKnownSidType.AnonymousSid, null);
    static readonly SecurityIdentifier SystemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
    static readonly SecurityIdentifier AdminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);

    public static SecurityIdentifier TryResolveServiceSid()
    {
        try
        {
            var acct = new NTAccount(ServiceAccountName);
            return (SecurityIdentifier)acct.Translate(typeof(SecurityIdentifier));
        }
        catch
        {
            return null;
        }
    }

    public static bool IsPrivilegedAdminOrSystem(IdentityReference idRef, SecurityIdentifier serviceSid)
    {
        var sid = idRef as SecurityIdentifier;
        if (sid == null)
        {
            try { sid = (SecurityIdentifier)idRef.Translate(typeof(SecurityIdentifier)); }
            catch { return false; }
        }
        if (sid.Equals(SystemSid) || sid.Equals(AdminsSid)) return true;
        // TrustedInstaller SID prefix S-1-5-80-956008885-...
        if (sid.Value.StartsWith("S-1-5-80-956008885-", StringComparison.OrdinalIgnoreCase)) return true;
        if (serviceSid != null && sid.Equals(serviceSid)) return true;
        return false;
    }

    /// <summary>
    /// Verifies that a binary or directory is NOT writable/modifiable by standard users.
    /// Any missing path or unreadable ACL defaults to FALSE (deny).
    /// </summary>
    public static bool IsPathProtectedFromNonAdminWrite(string targetPath)
    {
        try
        {
            if (string.IsNullOrEmpty(targetPath)) return false;
            string full = Path.GetFullPath(targetPath);
            AuthorizationRuleCollection rules;
            if (Directory.Exists(full))
            {
                DirectorySecurity ds = Directory.GetAccessControl(full, AccessControlSections.Access);
                rules = ds.GetAccessRules(true, true, typeof(SecurityIdentifier));
            }
            else if (File.Exists(full))
            {
                FileSecurity fs = File.GetAccessControl(full, AccessControlSections.Access);
                rules = fs.GetAccessRules(true, true, typeof(SecurityIdentifier));
            }
            else
            {
                return false;
            }
            if (rules == null || rules.Count == 0) return false;

            const int RawGenericWriteOrAllMask =
                unchecked((int)0x10000000) | // GENERIC_ALL
                unchecked((int)0x40000000) | // GENERIC_WRITE
                0x00010000 |                 // DELETE
                0x00040000 |                 // WRITE_DAC
                0x00080000;                  // WRITE_OWNER

            const FileSystemRights WriteOrChangeMask =
                FileSystemRights.WriteData |
                FileSystemRights.CreateFiles |
                FileSystemRights.CreateDirectories |
                FileSystemRights.AppendData |
                FileSystemRights.WriteExtendedAttributes |
                FileSystemRights.WriteAttributes |
                FileSystemRights.Delete |
                FileSystemRights.DeleteSubdirectoriesAndFiles |
                FileSystemRights.ChangePermissions |
                FileSystemRights.TakeOwnership;

            foreach (FileSystemAccessRule rule in rules)
            {
                if (rule == null || rule.AccessControlType != AccessControlType.Allow) continue;
                int rawRights = (int)rule.FileSystemRights;
                bool canWrite = ((rule.FileSystemRights & WriteOrChangeMask) != 0) || ((rawRights & RawGenericWriteOrAllMask) != 0);
                if (!canWrite) continue;
                if (!IsPrivilegedAdminOrSystem(rule.IdentityReference, null))
                {
                    return false;
                }
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    /// <summary>
    /// Verifies that the service credential store directory denies ALL access (even Read/List)
    /// to standard users (`Users`, `Authenticated Users`, `Everyone`, `Interactive`, or any non-admin/non-service SID).
    /// </summary>
    public static bool IsStoreDirectoryIsolated(string storeDir, SecurityIdentifier serviceSid)
    {
        try
        {
            if (string.IsNullOrEmpty(storeDir) || serviceSid == null) return false;
            string full = Path.GetFullPath(storeDir);
            if (!Directory.Exists(full)) return false;
            DirectorySecurity ds = Directory.GetAccessControl(full, AccessControlSections.Access);
            if (!ds.AreAccessRulesProtected) return false;
            AuthorizationRuleCollection rules = ds.GetAccessRules(true, true, typeof(SecurityIdentifier));
            if (rules == null || rules.Count == 0) return false;

            bool serviceHasAccess = false;
            foreach (FileSystemAccessRule rule in rules)
            {
                if (rule == null || rule.AccessControlType != AccessControlType.Allow) continue;
                var sid = rule.IdentityReference as SecurityIdentifier;
                if (sid != null && sid.Equals(serviceSid))
                {
                    serviceHasAccess = true;
                }
                if (!IsPrivilegedAdminOrSystem(rule.IdentityReference, serviceSid))
                {
                    return false;
                }
            }
            return serviceHasAccess;
        }
        catch
        {
            return false;
        }
    }

    public static string QueryProcessImagePath(IntPtr hProcess)
    {
        uint size = 2048;
        var sb = new StringBuilder((int)size);
        if (!BrokerNative.QueryFullProcessImageNameW(hProcess, 0, sb, ref size))
        {
            return "";
        }
        return sb.ToString();
    }

    public static string QueryProcessImagePathByPid(uint pid)
    {
        IntPtr hProc = BrokerNative.OpenProcess(BrokerNative.PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (hProc == IntPtr.Zero) return "";
        try
        {
            return QueryProcessImagePath(hProc);
        }
        finally
        {
            BrokerNative.CloseHandle(hProc);
        }
    }

    public static string ComputeFileSha256(string filePath)
    {
        using (var stream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(stream);
            var sb = new StringBuilder(hash.Length * 2);
            for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }
    }

    public static void GrantQueryLimitedInfoOnCurrentProcess(SecurityIdentifier serviceSid)
    {
        if (serviceSid == null) throw new InvalidOperationException("Service identity unavailable");
        IntPtr hSelf = BrokerNative.GetCurrentProcess();
        uint needed = 0;
        BrokerNative.GetKernelObjectSecurity(hSelf, BrokerNative.DACL_SECURITY_INFORMATION, null, 0, out needed);
        if (needed == 0 || needed > 65536) return;
        byte[] buf = new byte[needed];
        if (!BrokerNative.GetKernelObjectSecurity(hSelf, BrokerNative.DACL_SECURITY_INFORMATION, buf, needed, out needed))
        {
            return;
        }
        var rsd = new CommonSecurityDescriptor(false, false, buf, 0);
        DiscretionaryAcl dacl = rsd.DiscretionaryAcl;
        if (dacl == null) return;
        dacl.AddAccess(AccessControlType.Allow, serviceSid, (int)BrokerNative.PROCESS_QUERY_LIMITED_INFORMATION, InheritanceFlags.None, PropagationFlags.None);
        rsd.DiscretionaryAcl = dacl;
        byte[] updated = new byte[rsd.BinaryLength];
        rsd.GetBinaryForm(updated, 0);
        BrokerNative.SetKernelObjectSecurity(hSelf, BrokerNative.DACL_SECURITY_INFORMATION, updated);
    }

    /// <summary>
    /// Inspects parent process (x64 PEB CommandLine + Environment) from the same-user client bridge
    /// to ensure the caller is the genuine desktop CUSTCTF.exe without ELECTRON_RUN_AS_NODE or debug flags.
    /// </summary>
    public static void VerifyParentDesktopClient(string expectedInstallDir)
    {
        var pbi = new BrokerNative.PROCESS_BASIC_INFORMATION();
        int retLen;
        int ntStatus = BrokerNative.NtQueryInformationProcess(
            BrokerNative.GetCurrentProcess(),
            0,
            ref pbi,
            Marshal.SizeOf(typeof(BrokerNative.PROCESS_BASIC_INFORMATION)),
            out retLen);
        if (ntStatus != 0)
        {
            throw new BrokerException("无法读取调用方父进程信息，已默认拒绝访问", "broker_client_forbidden", 403);
        }
        long parentPidLong = pbi.InheritedFromUniqueProcessId.ToInt64();
        if (parentPidLong <= 0)
        {
            throw new BrokerException("调用方父进程无效，已默认拒绝访问", "broker_client_forbidden", 403);
        }
        uint parentPid = (uint)parentPidLong;
        IntPtr hParent = BrokerNative.OpenProcess(
            BrokerNative.PROCESS_QUERY_INFORMATION | BrokerNative.PROCESS_QUERY_LIMITED_INFORMATION | BrokerNative.PROCESS_VM_READ,
            false,
            parentPid);
        if (hParent == IntPtr.Zero)
        {
            throw new BrokerException("无权核实调用方父进程身份与启动参数，已拒绝访问托管密钥", "broker_client_forbidden", 403);
        }
        try
        {
            uint exitCode;
            if (!BrokerNative.GetExitCodeProcess(hParent, out exitCode) || exitCode != BrokerNative.STILL_ACTIVE)
            {
                throw new BrokerException("调用方父进程已退出，已拒绝访问托管密钥", "broker_client_forbidden", 403);
            }
            string parentExe = QueryProcessImagePath(hParent);
            string expectedExe = Path.GetFullPath(Path.Combine(expectedInstallDir, ClientExeName));
            if (string.IsNullOrEmpty(parentExe) || !string.Equals(Path.GetFullPath(parentExe), expectedExe, StringComparison.OrdinalIgnoreCase))
            {
                throw new BrokerException("调用进程不是受保护安装目录下的 CUSTCTF.exe，已拒绝访问托管密钥", "broker_client_forbidden", 403);
            }
            if (!IsPathProtectedFromNonAdminWrite(parentExe))
            {
                throw new BrokerException("CUSTCTF.exe 所在路径可被普通用户修改，已拒绝访问托管密钥", "broker_unprotected_install_path", 403);
            }
            VerifyParentPebCleanX64(hParent);
        }
        finally
        {
            BrokerNative.CloseHandle(hParent);
        }
    }

    static IntPtr ReadIntPtrFromProcess(IntPtr hProcess, IntPtr address)
    {
        byte[] buf = new byte[8];
        IntPtr read;
        if (!BrokerNative.ReadProcessMemory(hProcess, address, buf, 8, out read) || read.ToInt64() != 8)
        {
            throw new BrokerException("无法核实客户端启动参数内存，已默认拒绝", "broker_client_untampered_required", 403);
        }
        return new IntPtr(BitConverter.ToInt64(buf, 0));
    }

    static void VerifyParentPebCleanX64(IntPtr hParent)
    {
        var pbi = new BrokerNative.PROCESS_BASIC_INFORMATION();
        int retLen;
        if (BrokerNative.NtQueryInformationProcess(hParent, 0, ref pbi, Marshal.SizeOf(typeof(BrokerNative.PROCESS_BASIC_INFORMATION)), out retLen) != 0
            || pbi.PebBaseAddress == IntPtr.Zero)
        {
            throw new BrokerException("无法读取客户端 PEB，已默认拒绝", "broker_client_untampered_required", 403);
        }
        // Windows x64 PEB + 0x20 => RTL_USER_PROCESS_PARAMETERS*
        IntPtr procParams = ReadIntPtrFromProcess(hParent, new IntPtr(pbi.PebBaseAddress.ToInt64() + 0x20));
        if (procParams == IntPtr.Zero)
        {
            throw new BrokerException("无法读取客户端启动参数块，已默认拒绝", "broker_client_untampered_required", 403);
        }
        // RTL_USER_PROCESS_PARAMETERS + 0x70 => UNICODE_STRING CommandLine (16 bytes on x64)
        byte[] usBuf = new byte[16];
        IntPtr read;
        if (!BrokerNative.ReadProcessMemory(hParent, new IntPtr(procParams.ToInt64() + 0x70), usBuf, 16, out read) || read.ToInt64() != 16)
        {
            throw new BrokerException("无法核实客户端命令行参数，已默认拒绝", "broker_client_untampered_required", 403);
        }
        ushort cmdBytesLen = BitConverter.ToUInt16(usBuf, 0);
        IntPtr cmdPtr = new IntPtr(BitConverter.ToInt64(usBuf, 8));
        if (cmdBytesLen > 0 && cmdPtr != IntPtr.Zero)
        {
            int cap = Math.Min((int)cmdBytesLen, 32768);
            byte[] cmdRaw = new byte[cap];
            if (!BrokerNative.ReadProcessMemory(hParent, cmdPtr, cmdRaw, cap, out read))
            {
                throw new BrokerException("读取客户端命令行失败，已默认拒绝", "broker_client_untampered_required", 403);
            }
            string cmdLine = Encoding.Unicode.GetString(cmdRaw, 0, (int)read.ToInt64()).ToLowerInvariant();
            string[] badFlags = new string[] {
                "--inspect", "--remote-debugging-port", "--remote-debugging-pipe",
                "--gpu-launcher", "--eval", " -e ", "\t-e "
            };
            for (int i = 0; i < badFlags.Length; i++)
            {
                if (cmdLine.Contains(badFlags[i]))
                {
                    throw new BrokerException("检测到客户端包含调试或代码注入命令行参数，已拒绝访问托管密钥", "broker_client_untampered_required", 403);
                }
            }
        }

        // RTL_USER_PROCESS_PARAMETERS + 0x80 => PVOID Environment (UTF-16LE multi-string terminated by \0\0)
        IntPtr envPtr = ReadIntPtrFromProcess(hParent, new IntPtr(procParams.ToInt64() + 0x80));
        if (envPtr == IntPtr.Zero)
        {
            throw new BrokerException("无法核实客户端进程环境变量，已默认拒绝", "broker_client_untampered_required", 403);
        }
        var envBuilder = new StringBuilder();
        byte[] page = new byte[4096];
        long offset = 0;
        bool foundEnd = false;
        while (offset < 262144 && !foundEnd)
        {
            IntPtr bytesRead;
            if (!BrokerNative.ReadProcessMemory(hParent, new IntPtr(envPtr.ToInt64() + offset), page, page.Length, out bytesRead))
            {
                break;
            }
            int count = (int)bytesRead.ToInt64();
            if (count < 2) break;
            for (int i = 0; i + 3 < count; i += 2)
            {
                if (page[i] == 0 && page[i + 1] == 0 && page[i + 2] == 0 && page[i + 3] == 0)
                {
                    envBuilder.Append(Encoding.Unicode.GetString(page, 0, i + 2));
                    foundEnd = true;
                    break;
                }
            }
            if (!foundEnd)
            {
                envBuilder.Append(Encoding.Unicode.GetString(page, 0, count));
                offset += count;
            }
        }
        string[] envEntries = envBuilder.ToString().Split(new char[] { '\0' }, StringSplitOptions.RemoveEmptyEntries);
        for (int i = 0; i < envEntries.Length; i++)
        {
            string entry = envEntries[i];
            int eq = entry.IndexOf('=');
            if (eq <= 0) continue;
            string name = entry.Substring(0, eq).Trim();
            string val = entry.Substring(eq + 1).Trim();
            if (string.IsNullOrEmpty(val)) continue;
            if (name.Equals("ELECTRON_RUN_AS_NODE", StringComparison.OrdinalIgnoreCase)
                || name.Equals("NODE_OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                throw new BrokerException("检测到客户端设置了 ELECTRON_RUN_AS_NODE 或 NODE_OPTIONS，已拒绝访问托管密钥", "broker_client_untampered_required", 403);
            }
        }
    }

    /// <summary>
    /// Independent client-side verification ON THE EXACT CONNECTED PIPE HANDLE before sending any request or API key.
    /// Uses Win32 GetNamedPipeServerProcessId + SCM QueryServiceStatusEx/QueryServiceConfigW + NTFS DACL check.
    /// </summary>
    public static void VerifyConnectedPipeServer(SafePipeHandle pipeHandle, string expectedInstallDir)
    {
        uint serverPid;
        if (!BrokerNative.GetNamedPipeServerProcessId(pipeHandle, out serverPid) || serverPid == 0)
        {
            throw new BrokerException("GetNamedPipeServerProcessId 无法获取管道服务端进程 ID，已中止发送密钥", "broker_server_unverified", 503);
        }
        if (serverPid == (uint)Process.GetCurrentProcess().Id)
        {
            throw new BrokerException("管道服务端进程异常指向当前客户端进程，已中止连接", "broker_server_unverified", 503);
        }

        // Verify current user is NOT the service account
        SecurityIdentifier clientSid = WindowsIdentity.GetCurrent().User;
        SecurityIdentifier serviceSid = TryResolveServiceSid();
        if (clientSid == null || serviceSid == null || clientSid.Equals(serviceSid))
        {
            throw new BrokerException("无法区分当前登录用户与独立低权限凭据服务账户，已默认拒绝", "broker_server_unverified", 503);
        }

        // Query Windows SCM independently to confirm serverPid is the active CustCtfKeyBroker service running as NT SERVICE\CustCtfKeyBroker
        IntPtr scm = BrokerNative.OpenSCManagerW(null, null, BrokerNative.SC_MANAGER_CONNECT);
        if (scm == IntPtr.Zero)
        {
            throw new BrokerException("无法连接 Windows 服务控制管理器核验凭据服务身份，已中止发送请求", "broker_server_unverified", 503);
        }
        try
        {
            IntPtr svc = BrokerNative.OpenServiceW(scm, ServiceName, BrokerNative.SERVICE_QUERY_STATUS | BrokerNative.SERVICE_QUERY_CONFIG);
            if (svc == IntPtr.Zero)
            {
                throw new BrokerException("系统未注册 CustCtfKeyBroker 独立凭据服务，已拒绝连接未知管道", "broker_server_unverified", 503);
            }
            try
            {
                int sspSize = Marshal.SizeOf(typeof(BrokerNative.SERVICE_STATUS_PROCESS));
                IntPtr sspBuf = Marshal.AllocHGlobal(sspSize);
                try
                {
                    uint needed;
                    if (!BrokerNative.QueryServiceStatusEx(svc, BrokerNative.SC_STATUS_PROCESS_INFO, sspBuf, (uint)sspSize, out needed))
                    {
                        throw new BrokerException("无法查询 CustCtfKeyBroker 服务运行状态，已中止发送请求", "broker_server_unverified", 503);
                    }
                    var ssp = (BrokerNative.SERVICE_STATUS_PROCESS)Marshal.PtrToStructure(sspBuf, typeof(BrokerNative.SERVICE_STATUS_PROCESS));
                    if (ssp.dwCurrentState != BrokerNative.SERVICE_RUNNING || ssp.dwProcessId != serverPid)
                    {
                        throw new BrokerException("当前管道服务端 PID 与系统运行的 CustCtfKeyBroker 服务不一致，疑似管道抢占，已中止发送密钥", "broker_server_unverified", 503);
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(sspBuf);
                }

                uint cfgNeeded = 0;
                BrokerNative.QueryServiceConfigW(svc, IntPtr.Zero, 0, out cfgNeeded);
                if (cfgNeeded == 0 || cfgNeeded > 65536)
                {
                    throw new BrokerException("无法读取凭据服务账户配置，已中止发送请求", "broker_server_unverified", 503);
                }
                IntPtr cfgBuf = Marshal.AllocHGlobal((int)cfgNeeded);
                try
                {
                    if (!BrokerNative.QueryServiceConfigW(svc, cfgBuf, cfgNeeded, out cfgNeeded))
                    {
                        throw new BrokerException("读取凭据服务启动账户失败，已中止发送请求", "broker_server_unverified", 503);
                    }
                    var cfg = (BrokerNative.QUERY_SERVICE_CONFIG)Marshal.PtrToStructure(cfgBuf, typeof(BrokerNative.QUERY_SERVICE_CONFIG));
                    string startName = (cfg.lpServiceStartName ?? "").Trim();
                    if (!string.Equals(startName, ServiceAccountName, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new BrokerException("凭据服务未运行在独立的低权限虚拟服务账户 NT SERVICE\\CustCtfKeyBroker 下，已中止发送密钥", "broker_server_unverified", 503);
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(cfgBuf);
                }
            }
            finally
            {
                BrokerNative.CloseServiceHandle(svc);
            }
        }
        finally
        {
            BrokerNative.CloseServiceHandle(scm);
        }

        // Verify server executable path matches expected protected CustCtfKeyBroker.exe
        string serverExe = QueryProcessImagePathByPid(serverPid);
        string expectedServerExe = Path.GetFullPath(Path.Combine(expectedInstallDir, BrokerExeName));
        if (string.IsNullOrEmpty(serverExe) || !string.Equals(Path.GetFullPath(serverExe), expectedServerExe, StringComparison.OrdinalIgnoreCase))
        {
            throw new BrokerException("凭据服务程序路径与当前受保护安装目录不一致，已中止发送密钥", "broker_server_unverified", 503);
        }
        if (!IsPathProtectedFromNonAdminWrite(serverExe) || !IsPathProtectedFromNonAdminWrite(expectedInstallDir))
        {
            throw new BrokerException("凭据服务程序目录缺少非管理员写保护 ACL，已默认拒绝", "broker_unprotected_install_path", 503);
        }
    }
}

internal static class ClientBridgeRunner
{
    public static int Run()
    {
        Console.SetIn(new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false)));
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true });
        var ser = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        string firstLine = Console.In.ReadLine();
        if (string.IsNullOrEmpty(firstLine)) return 1;

        string reqId = "";
        try
        {
            var reqObj = ser.Deserialize<Dictionary<string, object>>(firstLine);
            if (reqObj != null && reqObj.ContainsKey("id") && reqObj["id"] != null)
            {
                reqId = Convert.ToString(reqObj["id"]);
            }
        }
        catch
        {
            WriteError(ser, "", "本地请求帧 JSON 格式错误", "broker_bad_frame", 400);
            return 1;
        }

        try
        {
            string selfExe = Assembly.GetExecutingAssembly().Location;
            string installDir = Path.GetDirectoryName(selfExe);
            string appDir = Path.Combine(installDir, "resources", "app");
            if (!SecurityChecks.IsPathProtectedFromNonAdminWrite(selfExe)
                || !SecurityChecks.IsPathProtectedFromNonAdminWrite(installDir)
                || !SecurityChecks.IsPathProtectedFromNonAdminWrite(appDir))
            {
                throw new BrokerException(
                    "CUST CTF 未安装在受管理员保护的只读目录（例如 Program Files），已保持安全默认并禁用独立密钥托管服务",
                    "broker_unprotected_install_path",
                    503);
            }

            // Verify parent is the genuine untampered CUSTCTF.exe
            SecurityChecks.VerifyParentDesktopClient(installDir);

            // Allow Session-0 NT SERVICE\CustCtfKeyBroker to inspect our image path via PROCESS_QUERY_LIMITED_INFORMATION
            SecurityChecks.GrantQueryLimitedInfoOnCurrentProcess(SecurityChecks.TryResolveServiceSid());

            using (var pipe = new NamedPipeClientStream(
                ".",
                SecurityChecks.PipeName,
                PipeAccessRights.ReadData | PipeAccessRights.WriteData | PipeAccessRights.Synchronize,
                PipeOptions.Asynchronous,
                TokenImpersonationLevel.Identification, HandleInheritability.None))
            {
                pipe.Connect(2800);

                // CRITICAL: Independently verify server identity ON THIS EXACT PIPE HANDLE before writing a single byte!
                SecurityChecks.VerifyConnectedPipeServer(pipe.SafePipeHandle, installDir);

                var utf8NoBom = new UTF8Encoding(false);
                var writer = new StreamWriter(pipe, utf8NoBom, 4096, true) { AutoFlush = true };
                var reader = new StreamReader(pipe, utf8NoBom, false, 4096, true);
                object writeLock = new object();

                // Forward optional abort frames from stdin in background
                Thread abortReader = new Thread(delegate()
                {
                    try
                    {
                        string line;
                        while ((line = Console.In.ReadLine()) != null)
                        {
                            if (line.IndexOf("\"abort\"", StringComparison.Ordinal) >= 0)
                            {
                                lock (writeLock)
                                {
                                    writer.WriteLine(line);
                                }
                            }
                        }
                    }
                    catch { }
                });
                abortReader.IsBackground = true;
                abortReader.Start();

                lock (writeLock)
                {
                    writer.WriteLine(firstLine);
                }

                string respLine;
                while ((respLine = reader.ReadLine()) != null)
                {
                    if (string.IsNullOrWhiteSpace(respLine)) continue;
                    var frame = ser.Deserialize<Dictionary<string, object>>(respLine);
                    if (frame == null) continue;
                    frame["clientServerVerified"] = true;
                    Console.Out.WriteLine(ser.Serialize(frame));
                    Console.Out.Flush();
                    if (frame.ContainsKey("type") && string.Equals(Convert.ToString(frame["type"]), "response", StringComparison.Ordinal))
                    {
                        break;
                    }
                }
            }
            return 0;
        }
        catch (System.TimeoutException)
        {
            WriteError(ser, reqId, "连接托管凭据服务超时，请确认 CustCtfKeyBroker 服务正在运行", "broker_unavailable", 503);
            return 0;
        }
        catch (BrokerException bex)
        {
            WriteError(ser, reqId, bex.Message, bex.Code, bex.StatusCode);
            return 0;
        }
        catch (Exception ex)
        {
            WriteError(ser, reqId, "托管凭据服务连接异常：" + ex.Message, "broker_unavailable", 503);
            return 0;
        }
    }

    static void WriteError(JavaScriptSerializer ser, string id, string message, string code, int statusCode)
    {
        var err = new Dictionary<string, object>();
        err["message"] = message;
        err["code"] = code;
        err["statusCode"] = statusCode;
        var resp = new Dictionary<string, object>();
        resp["id"] = id ?? "";
        resp["type"] = "response";
        resp["ok"] = false;
        resp["error"] = err;
        Console.Out.WriteLine(ser.Serialize(resp));
        Console.Out.Flush();
    }
}

internal sealed class BrokerServiceEngine
{
    static readonly HashSet<string> AllowedProviders = new HashSet<string>(StringComparer.Ordinal)
    {
        "deepseek", "zhipu", "openai-compatible"
    };
    static readonly HashSet<string> AllowedMethods = new HashSet<string>(StringComparer.Ordinal)
    {
        "status", "setKey", "clearKey", "discoverModels", "chatCompletions"
    };
    static readonly HashSet<string> AllowedChatFields = new HashSet<string>(StringComparer.Ordinal)
    {
        "model", "messages", "stream", "tools", "tool_choice", "max_tokens", "reasoning_effort", "temperature", "top_p", "stop"
    };

    readonly string storeDir;
    readonly string configFile;
    readonly string sealedMasterFile;
    readonly string storeFile;
    readonly string quotaFile;
    readonly string auditFile;
    readonly object stateLock = new object();

    byte[] masterKey;
    string allowedBridgeExe = "";
    string allowedBridgeSha256 = "";
    bool allowLoopbackHttp = false;
    int maxConcurrentRequests = 4;
    int maxRequestsPerMinute = 30;
    int maxRequestsPerDay = 600;
    int maxTokensPerRequest = 8192;
    int maxTokensPerDay = 2000000;

    Dictionary<string, object> storeOwners = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
    Dictionary<string, object> quotaOwners = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, int> activeByOwner = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, List<long>> recentByOwner = new Dictionary<string, List<long>>(StringComparer.OrdinalIgnoreCase);

    volatile bool running = false;
    readonly List<NamedPipeServerStream> activePipes = new List<NamedPipeServerStream>();
    readonly HttpClient httpClient;

    public BrokerServiceEngine(string storeDirectory)
    {
        storeDir = Path.GetFullPath(storeDirectory);
        configFile = Path.Combine(storeDir, "broker-config.json");
        sealedMasterFile = Path.Combine(storeDir, "master.key.dpapi");
        storeFile = Path.Combine(storeDir, "credentials.v1.json");
        quotaFile = Path.Combine(storeDir, "quota.v1.json");
        auditFile = Path.Combine(storeDir, "audit.jsonl");

        try
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;
        }
        catch
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        }

        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
        };
        httpClient = new HttpClient(handler);
        httpClient.Timeout = TimeSpan.FromMinutes(65);
    }

    JavaScriptSerializer CreateSerializer()
    {
        return new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
    }

    public void Start()
    {
        InitializeAndVerifyStore();
        running = true;
        for (int i = 0; i < 4; i++)
        {
            bool firstInstance = (i == 0);
            Thread worker = new Thread(delegate() { AcceptLoop(firstInstance); });
            worker.IsBackground = true;
            worker.Start();
        }
    }

    public void Stop()
    {
        running = false;
        lock (activePipes)
        {
            for (int i = 0; i < activePipes.Count; i++)
            {
                try { activePipes[i].Dispose(); } catch { }
            }
            activePipes.Clear();
        }
        try { httpClient.Dispose(); } catch { }
    }

    void InitializeAndVerifyStore()
    {
        SecurityIdentifier currentSid = WindowsIdentity.GetCurrent().User;
        if (currentSid == null || !currentSid.Value.StartsWith("S-1-5-80-", StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("CustCtfKeyBroker must run under a dedicated NT SERVICE virtual account (S-1-5-80-*).");
        }
        if (!SecurityChecks.IsStoreDirectoryIsolated(storeDir, currentSid))
        {
            throw new InvalidOperationException("KeyBroker store directory ACL is not isolated from non-privileged users.");
        }
        string legacyPlain = Path.Combine(storeDir, "master.key");
        if (File.Exists(legacyPlain))
        {
            throw new InvalidOperationException("Refusing to start: unsealed plaintext master.key detected.");
        }
        if (!File.Exists(configFile))
        {
            throw new InvalidOperationException("Missing broker-config.json in protected store directory.");
        }

        var ser = CreateSerializer();
        var cfg = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(configFile, Encoding.UTF8));
        if (cfg == null) throw new InvalidOperationException("Invalid broker-config.json.");

        allowedBridgeExe = cfg.ContainsKey("allowedBridgeExe") ? Convert.ToString(cfg["allowedBridgeExe"]).Trim() : "";
        allowedBridgeSha256 = cfg.ContainsKey("allowedBridgeSha256") ? Convert.ToString(cfg["allowedBridgeSha256"]).Trim().ToLowerInvariant() : "";
        if (string.IsNullOrEmpty(allowedBridgeExe) || string.IsNullOrEmpty(allowedBridgeSha256))
        {
            throw new InvalidOperationException("broker-config.json must specify allowedBridgeExe and allowedBridgeSha256.");
        }
        if (!SecurityChecks.IsPathProtectedFromNonAdminWrite(allowedBridgeExe))
        {
            throw new InvalidOperationException("Allowed bridge executable path is writable by non-admin users.");
        }
        if (cfg.ContainsKey("allowLoopbackHttp") && cfg["allowLoopbackHttp"] is bool)
        {
            allowLoopbackHttp = (bool)cfg["allowLoopbackHttp"];
        }

        byte[] masterEntropy = Encoding.UTF8.GetBytes("cust-ctf-broker-master-v1|" + currentSid.Value);
        if (File.Exists(sealedMasterFile))
        {
            byte[] rawSealed = File.ReadAllBytes(sealedMasterFile);
            masterKey = ProtectedData.Unprotect(rawSealed, masterEntropy, DataProtectionScope.CurrentUser);
            if (masterKey == null || masterKey.Length != 32)
            {
                throw new InvalidOperationException("Unsealed DPAPI master key has invalid length.");
            }
        }
        else
        {
            masterKey = new byte[32];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(masterKey);
            }
            byte[] sealedBytes = ProtectedData.Protect(masterKey, masterEntropy, DataProtectionScope.CurrentUser);
            WriteAtomicBytes(sealedMasterFile, sealedBytes);
        }

        if (File.Exists(storeFile))
        {
            var parsed = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(storeFile, Encoding.UTF8));
            if (parsed != null && parsed.ContainsKey("owners") && parsed["owners"] is Dictionary<string, object>)
            {
                storeOwners = (Dictionary<string, object>)parsed["owners"];
            }
        }
        if (File.Exists(quotaFile))
        {
            try
            {
                var parsedQ = ser.Deserialize<Dictionary<string, object>>(File.ReadAllText(quotaFile, Encoding.UTF8));
                if (parsedQ != null && parsedQ.ContainsKey("owners") && parsedQ["owners"] is Dictionary<string, object>)
                {
                    quotaOwners = (Dictionary<string, object>)parsedQ["owners"];
                }
            }
            catch { }
        }
    }

    static void WriteAtomicBytes(string targetFile, byte[] content)
    {
        string tmp = targetFile + ".tmp-" + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllBytes(tmp, content);
            if (File.Exists(targetFile)) File.Delete(targetFile);
            File.Move(tmp, targetFile);
        }
        finally
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
    }

    void PersistStoreLocked()
    {
        var root = new Dictionary<string, object>();
        root["version"] = 1;
        root["owners"] = storeOwners;
        byte[] json = Encoding.UTF8.GetBytes(CreateSerializer().Serialize(root) + "\n");
        WriteAtomicBytes(storeFile, json);
    }

    void PersistQuotaLocked()
    {
        try
        {
            var root = new Dictionary<string, object>();
            root["version"] = 1;
            root["owners"] = quotaOwners;
            byte[] json = Encoding.UTF8.GetBytes(CreateSerializer().Serialize(root) + "\n");
            WriteAtomicBytes(quotaFile, json);
        }
        catch { }
    }

    void AppendAudit(string evt, string ownerSid, string providerId, string extra)
    {
        try
        {
            var obj = new Dictionary<string, object>();
            obj["at"] = DateTime.UtcNow.ToString("o");
            obj["event"] = evt;
            if (!string.IsNullOrEmpty(ownerSid)) obj["ownerSid"] = ownerSid;
            if (!string.IsNullOrEmpty(providerId)) obj["providerId"] = providerId;
            if (!string.IsNullOrEmpty(extra)) obj["detail"] = extra;
            string line = CreateSerializer().Serialize(obj) + "\n";
            lock (stateLock)
            {
                File.AppendAllText(auditFile, line, new UTF8Encoding(false));
            }
        }
        catch { }
    }

    NamedPipeServerStream CreateSecureServerPipe(bool firstInstanceFlag)
    {
        SecurityIdentifier serviceSid = WindowsIdentity.GetCurrent().User;
        // 0x120183 grants pipe client read/write/synchronize WITHOUT FILE_CREATE_PIPE_INSTANCE (0x0004), WRITE_DAC, or WRITE_OWNER.
        string sddl = "D:P(D;;GA;;;NU)(D;;GA;;;AN)(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;" + serviceSid.Value + ")(A;;0x120183;;;IU)";
        IntPtr pSd = IntPtr.Zero;
        uint sdSize = 0;
        if (!BrokerNative.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out pSd, out sdSize) || pSd == IntPtr.Zero)
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "ConvertStringSecurityDescriptorToSecurityDescriptorW failed");
        }
        try
        {
            var sa = new BrokerNative.SECURITY_ATTRIBUTES
            {
                nLength = Marshal.SizeOf(typeof(BrokerNative.SECURITY_ATTRIBUTES)),
                lpSecurityDescriptor = pSd,
                bInheritHandle = 0,
            };
            uint openMode = BrokerNative.PIPE_ACCESS_DUPLEX | BrokerNative.FILE_FLAG_OVERLAPPED;
            if (firstInstanceFlag) openMode |= BrokerNative.FILE_FLAG_FIRST_PIPE_INSTANCE;
            uint pipeMode = BrokerNative.PIPE_TYPE_BYTE | BrokerNative.PIPE_READMODE_BYTE | BrokerNative.PIPE_WAIT | BrokerNative.PIPE_REJECT_REMOTE_CLIENTS;
            SafePipeHandle handle = BrokerNative.CreateNamedPipeW(
                SecurityChecks.FullPipePath,
                openMode,
                pipeMode,
                BrokerNative.PIPE_UNLIMITED_INSTANCES,
                65536,
                65536,
                0,
                ref sa);
            if (handle == null || handle.IsInvalid)
            {
                throw new Win32Exception(Marshal.GetLastWin32Error(), "CreateNamedPipeW failed");
            }
            return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
        }
        finally
        {
            if (pSd != IntPtr.Zero) BrokerNative.LocalFree(pSd);
        }
    }

    void AcceptLoop(bool useFirstFlagOnce)
    {
        bool first = useFirstFlagOnce;
        while (running)
        {
            NamedPipeServerStream pipe = null;
            try
            {
                pipe = CreateSecureServerPipe(first);
                first = false;
                lock (activePipes) { activePipes.Add(pipe); }
                pipe.WaitForConnection();
                NamedPipeServerStream connected = pipe;
                pipe = null;
                ThreadPool.QueueUserWorkItem(delegate(object state)
                {
                    HandleConnection((NamedPipeServerStream)state);
                }, connected);
            }
            catch
            {
                if (pipe != null)
                {
                    lock (activePipes) { activePipes.Remove(pipe); }
                    try { pipe.Dispose(); } catch { }
                }
                if (running) Thread.Sleep(100);
            }
        }
    }

    string VerifyConnectedClientAndGetOwnerSid(NamedPipeServerStream pipe, out bool isolationVerified, out string isolationReason)
    {
        SecurityIdentifier serviceSid = WindowsIdentity.GetCurrent().User;
        if (serviceSid == null || !serviceSid.Value.StartsWith("S-1-5-80-", StringComparison.OrdinalIgnoreCase))
        {
            throw new BrokerException("凭据服务未运行在独立的低权限虚拟服务账户下", "broker_isolation_unverified", 503);
        }

        uint clientPid;
        if (!BrokerNative.GetNamedPipeClientProcessId(pipe.SafePipeHandle, out clientPid) || clientPid == 0)
        {
            throw new BrokerException("无法获取本地调用方进程 ID，已拒绝访问", "broker_client_forbidden", 403);
        }

        // Impersonate after reading the first line purely at Identification level to extract kernel-verified TokenUser & TokenGroups
        string ownerSid = "";
        bool isInteractive = false;
        bool isNetwork = false;
        if (!BrokerNative.ImpersonateNamedPipeClient(pipe.SafePipeHandle))
        {
            throw new BrokerException("无法核实调用方系统账户令牌，已拒绝访问", "broker_client_forbidden", 403);
        }
        try
        {
            IntPtr hToken;
            if (!BrokerNative.OpenThreadToken(BrokerNative.GetCurrentThread(), BrokerNative.TOKEN_QUERY, true, out hToken) || hToken == IntPtr.Zero)
            {
                throw new BrokerException("无法读取调用方账户身份令牌，已拒绝访问", "broker_client_forbidden", 403);
            }
            try
            {
                using (var wi = new WindowsIdentity(hToken))
                {
                    if (wi.User != null) ownerSid = wi.User.Value;
                    IdentityReferenceCollection groups = wi.Groups;
                    if (groups != null)
                    {
                        var interactiveSid = new SecurityIdentifier(WellKnownSidType.InteractiveSid, null);
                        var networkSid = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
                        foreach (IdentityReference g in groups)
                        {
                            var gSid = g as SecurityIdentifier;
                            if (gSid == null) continue;
                            if (gSid.Equals(interactiveSid)) isInteractive = true;
                            if (gSid.Equals(networkSid)) isNetwork = true;
                        }
                    }
                }
            }
            finally
            {
                BrokerNative.CloseHandle(hToken);
            }
        }
        finally
        {
            BrokerNative.RevertToSelf();
        }

        if (isNetwork || !isInteractive)
        {
            AppendAudit("rejected_peer", ownerSid, "", "non_interactive_or_network");
            throw new BrokerException("托管凭据服务仅允许本机交互登录会话访问，禁止远端或网络会话访问", "broker_remote_client_forbidden", 403);
        }
        if (string.IsNullOrEmpty(ownerSid) || string.Equals(ownerSid, serviceSid.Value, StringComparison.OrdinalIgnoreCase))
        {
            AppendAudit("rejected_peer", ownerSid, "", "invalid_or_same_sid");
            throw new BrokerException("调用方账户身份异常，已拒绝访问", "broker_client_forbidden", 403);
        }

        string clientExe = SecurityChecks.QueryProcessImagePathByPid(clientPid);
        if (string.IsNullOrEmpty(clientExe)
            || !string.Equals(Path.GetFullPath(clientExe), Path.GetFullPath(allowedBridgeExe), StringComparison.OrdinalIgnoreCase))
        {
            AppendAudit("rejected_peer", ownerSid, "", "client_exe_mismatch:" + clientExe);
            throw new BrokerException("调用进程不是受信任的 CUST CTF 凭据校验组件，已拒绝访问托管密钥", "broker_client_forbidden", 403);
        }
        if (!SecurityChecks.IsPathProtectedFromNonAdminWrite(clientExe)
            || !SecurityChecks.IsPathProtectedFromNonAdminWrite(Path.GetDirectoryName(clientExe)))
        {
            AppendAudit("rejected_peer", ownerSid, "", "client_path_writable");
            throw new BrokerException("客户端安装目录可被普通用户修改，已拒绝访问托管密钥", "broker_unprotected_install_path", 403);
        }
        string actualSha = SecurityChecks.ComputeFileSha256(clientExe);
        if (!string.Equals(actualSha, allowedBridgeSha256, StringComparison.OrdinalIgnoreCase))
        {
            AppendAudit("rejected_peer", ownerSid, "", "sha256_mismatch");
            throw new BrokerException("客户端程序完整性校验未通过，已拒绝访问托管密钥", "broker_client_forbidden", 403);
        }

        bool storeOk = SecurityChecks.IsStoreDirectoryIsolated(storeDir, serviceSid);
        bool serviceExeOk = SecurityChecks.IsPathProtectedFromNonAdminWrite(Assembly.GetExecutingAssembly().Location);
        isolationVerified = storeOk && serviceExeOk;
        isolationReason = !storeOk ? "store_acl_unverified" : (!serviceExeOk ? "service_paths_unprotected" : "verified_service_isolation");
        return ownerSid;
    }

    void HandleConnection(NamedPipeServerStream pipe)
    {
        var ser = CreateSerializer();
        var utf8NoBom = new UTF8Encoding(false);
        object writeLock = new object();
        var inflightCts = new Dictionary<string, CancellationTokenSource>(StringComparer.Ordinal);
        try
        {
            var reader = new StreamReader(pipe, utf8NoBom, false, 4096, true);
            var writer = new StreamWriter(pipe, utf8NoBom, 4096, true) { AutoFlush = true };
            bool peerChecked = false;
            string ownerSid = "";
            bool isolationVerified = false;
            string isolationReason = "";

            string line;
            while ((line = reader.ReadLine()) != null)
            {
                if (line.Length > 2621440)
                {
                    WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse("", "通信帧超出上限", "broker_frame_too_large", 413));
                    break;
                }
                if (string.IsNullOrWhiteSpace(line)) continue;
                Dictionary<string, object> frame;
                try
                {
                    frame = ser.Deserialize<Dictionary<string, object>>(line);
                }
                catch
                {
                    WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse("", "非法 JSON 请求帧", "broker_bad_frame", 400));
                    continue;
                }
                if (frame == null) continue;
                string id = frame.ContainsKey("id") && frame["id"] != null ? Convert.ToString(frame["id"]) : "";
                string frameType = frame.ContainsKey("type") && frame["type"] != null ? Convert.ToString(frame["type"]) : "";

                if (string.Equals(frameType, "abort", StringComparison.Ordinal))
                {
                    lock (inflightCts)
                    {
                        CancellationTokenSource cts;
                        if (inflightCts.TryGetValue(id, out cts))
                        {
                            try { cts.Cancel(); } catch { }
                        }
                    }
                    continue;
                }
                if (!string.Equals(frameType, "request", StringComparison.Ordinal) || string.IsNullOrEmpty(id))
                {
                    continue;
                }

                if (!peerChecked)
                {
                    try
                    {
                        ownerSid = VerifyConnectedClientAndGetOwnerSid(pipe, out isolationVerified, out isolationReason);
                        peerChecked = true;
                    }
                    catch (BrokerException bex)
                    {
                        WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, bex.Message, bex.Code, bex.StatusCode));
                        break;
                    }
                    catch (Exception ex)
                    {
                        WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, "客户端身份核验失败：" + ex.Message, "broker_client_forbidden", 403));
                        break;
                    }
                }

                string method = frame.ContainsKey("method") && frame["method"] != null ? Convert.ToString(frame["method"]).Trim() : "";
                var reqParams = (frame.ContainsKey("params") && frame["params"] is Dictionary<string, object>)
                    ? (Dictionary<string, object>)frame["params"]
                    : new Dictionary<string, object>();

                if (string.Equals(method, "chatCompletions", StringComparison.Ordinal))
                {
                    var cts = new CancellationTokenSource();
                    lock (inflightCts) { inflightCts[id] = cts; }
                    Task.Run(async delegate()
                    {
                        try
                        {
                            await HandleChatCompletionsAsync(id, ownerSid, isolationVerified, isolationReason, reqParams, writer, writeLock, ser, cts.Token);
                            var doneRes = new Dictionary<string, object>();
                            doneRes["done"] = true;
                            WriteFrameLocked(writer, writeLock, ser, MakeOkResponse(id, doneRes));
                        }
                        catch (BrokerException bex)
                        {
                            WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, bex.Message, bex.Code, bex.StatusCode));
                        }
                        catch (Exception ex)
                        {
                            WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, ex.Message, "broker_error", 502));
                        }
                        finally
                        {
                            lock (inflightCts) { inflightCts.Remove(id); }
                            cts.Dispose();
                        }
                    });
                    continue;
                }

                try
                {
                    if (!AllowedMethods.Contains(method))
                    {
                        throw new BrokerException("托管凭据服务拒绝未授权接口：" + method, "broker_method_forbidden", 403);
                    }
                    object result = null;
                    if (string.Equals(method, "status", StringComparison.Ordinal))
                    {
                        result = BuildStatus(ownerSid, isolationVerified, isolationReason);
                    }
                    else if (string.Equals(method, "setKey", StringComparison.Ordinal))
                    {
                        result = HandleSetKey(ownerSid, isolationVerified, isolationReason, reqParams);
                    }
                    else if (string.Equals(method, "clearKey", StringComparison.Ordinal))
                    {
                        result = HandleClearKey(ownerSid, isolationVerified, isolationReason, reqParams);
                    }
                    else if (string.Equals(method, "discoverModels", StringComparison.Ordinal))
                    {
                        result = HandleDiscoverModelsAsync(ownerSid, isolationVerified, isolationReason, reqParams).GetAwaiter().GetResult();
                    }
                    WriteFrameLocked(writer, writeLock, ser, MakeOkResponse(id, result));
                }
                catch (BrokerException bex)
                {
                    WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, bex.Message, bex.Code, bex.StatusCode));
                }
                catch (Exception ex)
                {
                    WriteFrameLocked(writer, writeLock, ser, MakeErrorResponse(id, ex.Message, "broker_error", 400));
                }
            }
        }
        catch { }
        finally
        {
            lock (inflightCts)
            {
                foreach (var kv in inflightCts)
                {
                    try { kv.Value.Cancel(); } catch { }
                }
            }
            lock (activePipes) { activePipes.Remove(pipe); }
            try { pipe.Dispose(); } catch { }
        }
    }

    static void WriteFrameLocked(StreamWriter writer, object writeLock, JavaScriptSerializer ser, Dictionary<string, object> payload)
    {
        try
        {
            string text = ser.Serialize(payload);
            lock (writeLock)
            {
                writer.WriteLine(text);
            }
        }
        catch { }
    }

    static Dictionary<string, object> MakeOkResponse(string id, object result)
    {
        var d = new Dictionary<string, object>();
        d["id"] = id;
        d["type"] = "response";
        d["ok"] = true;
        d["result"] = result;
        return d;
    }

    static Dictionary<string, object> MakeErrorResponse(string id, string message, string code, int statusCode)
    {
        var err = new Dictionary<string, object>();
        err["message"] = message;
        err["code"] = code;
        err["statusCode"] = statusCode;
        var d = new Dictionary<string, object>();
        d["id"] = id;
        d["type"] = "response";
        d["ok"] = false;
        d["error"] = err;
        return d;
    }

    void AssertIsolation(bool isolationVerified, string isolationReason)
    {
        if (!isolationVerified)
        {
            throw new BrokerException("托管凭据服务隔离校验未通过（" + isolationReason + "），已默认拒绝操作", "broker_isolation_unverified", 503);
        }
    }

    Uri ParseBrokerUrl(string raw)
    {
        string address = (raw ?? "").Trim();
        if (string.IsNullOrEmpty(address))
        {
            throw new BrokerException("请填写完整的 Base URL", "broker_invalid_url", 400);
        }
        for (int i = 0; i < address.Length; i++)
        {
            char c = address[i];
            if (c <= 0x1f || c == 0x7f || c == '?' || c == '#' || c == '\\' || char.IsWhiteSpace(c))
            {
                throw new BrokerException("请使用不含凭据、参数和片段的 HTTPS 地址", "broker_invalid_url", 400);
            }
        }
        Uri uri;
        if (!Uri.TryCreate(address, UriKind.Absolute, out uri) || !string.IsNullOrEmpty(uri.UserInfo) || address.Contains("@"))
        {
            throw new BrokerException("请填写完整且不含凭据的模型地址", "broker_invalid_url", 400);
        }
        bool isHttps = string.Equals(uri.Scheme, "https", StringComparison.OrdinalIgnoreCase);
        bool isHttp = string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase);
        if (!isHttps && !isHttp)
        {
            throw new BrokerException("请使用 HTTPS 模型地址", "broker_invalid_url", 400);
        }
        string[] segs = uri.AbsolutePath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
        for (int i = 0; i < segs.Length; i++)
        {
            if (segs[i] == "." || segs[i] == "..")
            {
                throw new BrokerException("模型地址不能包含路径穿越片段", "broker_invalid_url", 400);
            }
        }
        if (!isHttps)
        {
            bool isLoopback = string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(uri.Host, "localhost", StringComparison.OrdinalIgnoreCase)
                || string.Equals(uri.Host, "::1", StringComparison.OrdinalIgnoreCase);
            if (!allowLoopbackHttp || !isLoopback)
            {
                throw new BrokerException("托管凭据服务仅支持已确认的 HTTPS 模型地址", "broker_https_required", 400);
            }
        }
        return uri;
    }

    Dictionary<string, object> SealApiKey(string ownerSid, string providerId, string boundUrl, string apiKey)
    {
        byte[] aad = Encoding.UTF8.GetBytes("cust-ctf-broker-v1|" + ownerSid + "|" + providerId + "|" + boundUrl);
        byte[] dpapiLayer = ProtectedData.Protect(Encoding.UTF8.GetBytes(apiKey), aad, DataProtectionScope.CurrentUser);
        byte[] iv = new byte[16];
        using (var rng = new RNGCryptoServiceProvider()) { rng.GetBytes(iv); }
        byte[] cipherBytes;
        using (var aes = Aes.Create())
        {
            aes.KeySize = 256;
            aes.Mode = CipherMode.CBC;
            aes.Padding = PaddingMode.PKCS7;
            aes.Key = masterKey;
            aes.IV = iv;
            using (var enc = aes.CreateEncryptor())
            {
                cipherBytes = enc.TransformFinalBlock(dpapiLayer, 0, dpapiLayer.Length);
            }
        }
        byte[] mac;
        using (var hmac = new HMACSHA256(masterKey))
        {
            var buf = new byte[aad.Length + iv.Length + cipherBytes.Length];
            Buffer.BlockCopy(aad, 0, buf, 0, aad.Length);
            Buffer.BlockCopy(iv, 0, buf, aad.Length, iv.Length);
            Buffer.BlockCopy(cipherBytes, 0, buf, aad.Length + iv.Length, cipherBytes.Length);
            mac = hmac.ComputeHash(buf);
        }
        var env = new Dictionary<string, object>();
        env["alg"] = "dpapi+aes256cbc+hmacsha256";
        env["iv"] = Convert.ToBase64String(iv);
        env["ct"] = Convert.ToBase64String(cipherBytes);
        env["mac"] = Convert.ToBase64String(mac);
        return env;
    }

    string UnsealApiKey(string ownerSid, string providerId, string boundUrl, Dictionary<string, object> env)
    {
        if (env == null || !env.ContainsKey("iv") || !env.ContainsKey("ct") || !env.ContainsKey("mac"))
        {
            throw new BrokerException("托管密钥存储记录损坏，已拒绝解密", "broker_store_corrupted", 500);
        }
        try
        {
            byte[] aad = Encoding.UTF8.GetBytes("cust-ctf-broker-v1|" + ownerSid + "|" + providerId + "|" + boundUrl);
            byte[] iv = Convert.FromBase64String(Convert.ToString(env["iv"]));
            byte[] cipherBytes = Convert.FromBase64String(Convert.ToString(env["ct"]));
            byte[] expectedMac = Convert.FromBase64String(Convert.ToString(env["mac"]));
            byte[] actualMac;
            using (var hmac = new HMACSHA256(masterKey))
            {
                var buf = new byte[aad.Length + iv.Length + cipherBytes.Length];
                Buffer.BlockCopy(aad, 0, buf, 0, aad.Length);
                Buffer.BlockCopy(iv, 0, buf, aad.Length, iv.Length);
                Buffer.BlockCopy(cipherBytes, 0, buf, aad.Length + iv.Length, cipherBytes.Length);
                actualMac = hmac.ComputeHash(buf);
            }
            if (actualMac.Length != expectedMac.Length) throw new Exception("mac_len");
            int diff = 0;
            for (int i = 0; i < actualMac.Length; i++) diff |= (actualMac[i] ^ expectedMac[i]);
            if (diff != 0) throw new Exception("mac_mismatch");

            byte[] dpapiLayer;
            using (var aes = Aes.Create())
            {
                aes.KeySize = 256;
                aes.Mode = CipherMode.CBC;
                aes.Padding = PaddingMode.PKCS7;
                aes.Key = masterKey;
                aes.IV = iv;
                using (var dec = aes.CreateDecryptor())
                {
                    dpapiLayer = dec.TransformFinalBlock(cipherBytes, 0, cipherBytes.Length);
                }
            }
            byte[] plainBytes = ProtectedData.Unprotect(dpapiLayer, aad, DataProtectionScope.CurrentUser);
            string plain = Encoding.UTF8.GetString(plainBytes);
            Array.Clear(plainBytes, 0, plainBytes.Length);
            if (string.IsNullOrEmpty(plain)) throw new Exception("empty");
            return plain;
        }
        catch
        {
            throw new BrokerException("托管密钥完整性或绑定地址校验未通过，已拒绝解密", "broker_store_corrupted", 500);
        }
    }

    Dictionary<string, object> GetOwnerMapLocked(string ownerSid, bool create)
    {
        if (storeOwners.ContainsKey(ownerSid) && storeOwners[ownerSid] is Dictionary<string, object>)
        {
            return (Dictionary<string, object>)storeOwners[ownerSid];
        }
        if (create)
        {
            var m = new Dictionary<string, object>(StringComparer.Ordinal);
            storeOwners[ownerSid] = m;
            return m;
        }
        return new Dictionary<string, object>(StringComparer.Ordinal);
    }

    static long CurrentMinuteBucket()
    {
        return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMinutes;
    }

    static long NowMs()
    {
        return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
    }

    Dictionary<string, object> SummarizeUsageLocked(string ownerSid, out ArrayList prunedBuckets, out List<long> recentList)
    {
        long nowMin = CurrentMinuteBucket();
        long cutoff = nowMin - 1440;
        Dictionary<string, object> qEntry = null;
        if (quotaOwners.ContainsKey(ownerSid) && quotaOwners[ownerSid] is Dictionary<string, object>)
        {
            qEntry = (Dictionary<string, object>)quotaOwners[ownerSid];
        }
        else
        {
            qEntry = new Dictionary<string, object>();
            quotaOwners[ownerSid] = qEntry;
        }
        var rawBuckets = qEntry.ContainsKey("buckets") && qEntry["buckets"] is ArrayList
            ? (ArrayList)qEntry["buckets"]
            : new ArrayList();
        prunedBuckets = new ArrayList();
        int calls24h = 0;
        int tokens24h = 0;
        for (int i = 0; i < rawBuckets.Count; i++)
        {
            var b = rawBuckets[i] as Dictionary<string, object>;
            if (b == null || !b.ContainsKey("minute")) continue;
            long m = Convert.ToInt64(b["minute"]);
            if (m <= cutoff) continue;
            int c = b.ContainsKey("calls") ? Convert.ToInt32(b["calls"]) : 0;
            int t = b.ContainsKey("tokens") ? Convert.ToInt32(b["tokens"]) : 0;
            calls24h += Math.Max(0, c);
            tokens24h += Math.Max(0, t);
            prunedBuckets.Add(b);
        }
        qEntry["buckets"] = prunedBuckets;

        long nowMs = NowMs();
        if (!recentByOwner.TryGetValue(ownerSid, out recentList))
        {
            recentList = new List<long>();
            recentByOwner[ownerSid] = recentList;
        }
        recentList.RemoveAll(delegate(long ts) { return (nowMs - ts) >= 60000; });

        int active = activeByOwner.ContainsKey(ownerSid) ? activeByOwner[ownerSid] : 0;
        var summary = new Dictionary<string, object>();
        summary["activeRequests"] = active;
        summary["callsLastMinute"] = recentList.Count;
        summary["calls24h"] = calls24h;
        summary["tokens24h"] = tokens24h;
        return summary;
    }

    void AcquireSlot(string ownerSid, bool checkTokens)
    {
        lock (stateLock)
        {
            ArrayList buckets;
            List<long> recent;
            Dictionary<string, object> usage = SummarizeUsageLocked(ownerSid, out buckets, out recent);
            int active = Convert.ToInt32(usage["activeRequests"]);
            int perMin = Convert.ToInt32(usage["callsLastMinute"]);
            int calls24 = Convert.ToInt32(usage["calls24h"]);
            int tokens24 = Convert.ToInt32(usage["tokens24h"]);

            if (active >= maxConcurrentRequests)
            {
                throw new BrokerException("托管凭据服务并发请求已达上限，请稍后重试", "broker_rate_limited", 429);
            }
            if (perMin >= maxRequestsPerMinute)
            {
                throw new BrokerException("托管凭据服务每分钟请求频率已达上限，请稍后重试", "broker_rate_limited", 429);
            }
            if (calls24 >= maxRequestsPerDay)
            {
                throw new BrokerException("托管凭据服务 24 小时调用次数已达安全上限", "broker_quota_exceeded", 429);
            }
            if (checkTokens && tokens24 >= maxTokensPerDay)
            {
                throw new BrokerException("托管凭据服务 24 小时累计 Token 已达安全上限", "broker_quota_exceeded", 429);
            }

            activeByOwner[ownerSid] = active + 1;
            recent.Add(NowMs());
            long nowMin = CurrentMinuteBucket();
            Dictionary<string, object> cur = null;
            for (int i = 0; i < buckets.Count; i++)
            {
                var b = buckets[i] as Dictionary<string, object>;
                if (b != null && Convert.ToInt64(b["minute"]) == nowMin) { cur = b; break; }
            }
            if (cur == null)
            {
                cur = new Dictionary<string, object>();
                cur["minute"] = nowMin;
                cur["calls"] = 0;
                cur["tokens"] = 0;
                buckets.Add(cur);
            }
            cur["calls"] = Convert.ToInt32(cur["calls"]) + 1;
            PersistQuotaLocked();
        }
    }

    void ReleaseSlot(string ownerSid, int addTokens)
    {
        lock (stateLock)
        {
            int cur = activeByOwner.ContainsKey(ownerSid) ? activeByOwner[ownerSid] : 1;
            if (cur <= 1) activeByOwner.Remove(ownerSid);
            else activeByOwner[ownerSid] = cur - 1;

            if (addTokens > 0)
            {
                ArrayList buckets;
                List<long> recent;
                SummarizeUsageLocked(ownerSid, out buckets, out recent);
                long nowMin = CurrentMinuteBucket();
                Dictionary<string, object> b = null;
                for (int i = 0; i < buckets.Count; i++)
                {
                    var item = buckets[i] as Dictionary<string, object>;
                    if (item != null && Convert.ToInt64(item["minute"]) == nowMin) { b = item; break; }
                }
                if (b == null)
                {
                    b = new Dictionary<string, object>();
                    b["minute"] = nowMin;
                    b["calls"] = 0;
                    b["tokens"] = 0;
                    buckets.Add(b);
                }
                b["tokens"] = Convert.ToInt32(b["tokens"]) + addTokens;
                PersistQuotaLocked();
            }
        }
    }

    Dictionary<string, object> BuildStatus(string ownerSid, bool isolationVerified, string isolationReason)
    {
        lock (stateLock)
        {
            var ownerMap = GetOwnerMapLocked(ownerSid, false);
            var providers = new Dictionary<string, object>();
            foreach (string pid in AllowedProviders)
            {
                var pInfo = new Dictionary<string, object>();
                if (ownerMap.ContainsKey(pid) && ownerMap[pid] is Dictionary<string, object>)
                {
                    var rec = (Dictionary<string, object>)ownerMap[pid];
                    string url = rec.ContainsKey("boundBaseURL") ? Convert.ToString(rec["boundBaseURL"]) : "";
                    pInfo["configured"] = !string.IsNullOrEmpty(url) && rec.ContainsKey("envelope");
                    pInfo["boundBaseURL"] = url;
                    pInfo["updatedAt"] = rec.ContainsKey("updatedAt") ? rec["updatedAt"] : null;
                }
                else
                {
                    pInfo["configured"] = false;
                    pInfo["boundBaseURL"] = "";
                    pInfo["updatedAt"] = null;
                }
                providers[pid] = pInfo;
            }
            ArrayList buckets;
            List<long> recent;
            var usage = SummarizeUsageLocked(ownerSid, out buckets, out recent);
            var quota = new Dictionary<string, object>();
            quota["maxConcurrentRequests"] = maxConcurrentRequests;
            quota["maxRequestsPerMinute"] = maxRequestsPerMinute;
            quota["maxRequestsPerDay"] = maxRequestsPerDay;
            quota["maxTokensPerRequest"] = maxTokensPerRequest;
            quota["maxTokensPerDay"] = maxTokensPerDay;

            var res = new Dictionary<string, object>();
            res["protocolVersion"] = 1;
            res["available"] = isolationVerified;
            res["isolationVerified"] = isolationVerified;
            res["isolationReason"] = isolationReason;
            res["serviceAccount"] = WindowsIdentity.GetCurrent().User.Value;
            res["httpsOnly"] = !allowLoopbackHttp;
            res["quota"] = quota;
            res["usage"] = usage;
            res["providers"] = providers;
            return res;
        }
    }

    Dictionary<string, object> HandleSetKey(string ownerSid, bool isolationVerified, string isolationReason, Dictionary<string, object> reqParams)
    {
        AssertIsolation(isolationVerified, isolationReason);
        string providerId = reqParams.ContainsKey("provider") ? Convert.ToString(reqParams["provider"]).Trim() : "";
        if (!AllowedProviders.Contains(providerId))
        {
            throw new BrokerException("托管凭据服务不支持供应商：" + providerId, "broker_invalid_provider", 400);
        }
        string address = reqParams.ContainsKey("baseURL") ? Convert.ToString(reqParams["baseURL"]).Trim() : "";
        Uri parsed = ParseBrokerUrl(address);
        string apiKey = reqParams.ContainsKey("apiKey") ? Convert.ToString(reqParams["apiKey"]).Trim() : "";
        if (string.IsNullOrEmpty(apiKey) || apiKey.Length > 4096 || apiKey.IndexOf('\r') >= 0 || apiKey.IndexOf('\n') >= 0 || apiKey.IndexOf('\0') >= 0)
        {
            throw new BrokerException("请填写有效的 API Key", "broker_invalid_key", 400);
        }
        string confirmPrev = reqParams.ContainsKey("confirmPreviousBaseURL") && reqParams["confirmPreviousBaseURL"] != null
            ? Convert.ToString(reqParams["confirmPreviousBaseURL"]).Trim()
            : "";

        lock (stateLock)
        {
            var ownerMap = GetOwnerMapLocked(ownerSid, true);
            if (ownerMap.ContainsKey(providerId) && ownerMap[providerId] is Dictionary<string, object>)
            {
                var existing = (Dictionary<string, object>)ownerMap[providerId];
                string prevUrl = existing.ContainsKey("boundBaseURL") ? Convert.ToString(existing["boundBaseURL"]) : "";
                if (!string.IsNullOrEmpty(prevUrl) && !string.Equals(prevUrl, address, StringComparison.Ordinal) && !string.Equals(confirmPrev, prevUrl, StringComparison.Ordinal))
                {
                    throw new BrokerException("托管地址发生变更，请先确认原绑定地址", "broker_confirm_url", 409);
                }
            }
            var rec = new Dictionary<string, object>();
            rec["boundBaseURL"] = address;
            rec["updatedAt"] = DateTime.UtcNow.ToString("o");
            rec["envelope"] = SealApiKey(ownerSid, providerId, address, apiKey);
            ownerMap[providerId] = rec;
            PersistStoreLocked();
        }
        AppendAudit("set_key", ownerSid, providerId, parsed.GetLeftPart(UriPartial.Authority));
        var result = new Dictionary<string, object>();
        result["provider"] = providerId;
        result["configured"] = true;
        result["boundBaseURL"] = address;
        result["status"] = BuildStatus(ownerSid, isolationVerified, isolationReason);
        return result;
    }

    Dictionary<string, object> HandleClearKey(string ownerSid, bool isolationVerified, string isolationReason, Dictionary<string, object> reqParams)
    {
        AssertIsolation(isolationVerified, isolationReason);
        string providerId = reqParams.ContainsKey("provider") ? Convert.ToString(reqParams["provider"]).Trim() : "";
        if (!AllowedProviders.Contains(providerId))
        {
            throw new BrokerException("托管凭据服务不支持供应商：" + providerId, "broker_invalid_provider", 400);
        }
        bool existed = false;
        lock (stateLock)
        {
            var ownerMap = GetOwnerMapLocked(ownerSid, false);
            if (ownerMap.ContainsKey(providerId))
            {
                ownerMap.Remove(providerId);
                existed = true;
                PersistStoreLocked();
            }
        }
        if (existed) AppendAudit("clear_key", ownerSid, providerId, "");
        var result = new Dictionary<string, object>();
        result["provider"] = providerId;
        result["cleared"] = existed;
        result["status"] = BuildStatus(ownerSid, isolationVerified, isolationReason);
        return result;
    }

    async Task<Dictionary<string, object>> HandleDiscoverModelsAsync(
        string ownerSid,
        bool isolationVerified,
        string isolationReason,
        Dictionary<string, object> reqParams)
    {
        AssertIsolation(isolationVerified, isolationReason);
        string providerId = reqParams.ContainsKey("provider") ? Convert.ToString(reqParams["provider"]).Trim() : "";
        if (!AllowedProviders.Contains(providerId))
        {
            throw new BrokerException("托管凭据服务不支持供应商：" + providerId, "broker_invalid_provider", 400);
        }
        string address = reqParams.ContainsKey("baseURL") ? Convert.ToString(reqParams["baseURL"]).Trim() : "";
        ParseBrokerUrl(address);
        string typedKey = reqParams.ContainsKey("apiKey") && reqParams["apiKey"] != null ? Convert.ToString(reqParams["apiKey"]).Trim() : "";
        string confirmPrev = reqParams.ContainsKey("confirmPreviousBaseURL") && reqParams["confirmPreviousBaseURL"] != null ? Convert.ToString(reqParams["confirmPreviousBaseURL"]).Trim() : "";

        string credential = "";
        lock (stateLock)
        {
            var ownerMap = GetOwnerMapLocked(ownerSid, false);
            Dictionary<string, object> stored = ownerMap.ContainsKey(providerId) ? (ownerMap[providerId] as Dictionary<string, object>) : null;
            if (!string.IsNullOrEmpty(typedKey))
            {
                if (stored != null && stored.ContainsKey("boundBaseURL"))
                {
                    string bound = Convert.ToString(stored["boundBaseURL"]);
                    if (!string.IsNullOrEmpty(bound) && !string.Equals(bound, address, StringComparison.Ordinal) && !string.Equals(confirmPrev, bound, StringComparison.Ordinal))
                    {
                        throw new BrokerException("地址已改变，请重新填写 API Key 并确认新地址", "broker_confirm_url", 409);
                    }
                }
                credential = typedKey;
            }
            else
            {
                if (stored == null || !stored.ContainsKey("boundBaseURL") || !stored.ContainsKey("envelope"))
                {
                    throw new BrokerException("托管凭据服务尚未保存该供应商的 API Key", "broker_key_missing", 404);
                }
                string bound = Convert.ToString(stored["boundBaseURL"]);
                if (!string.Equals(bound, address, StringComparison.Ordinal))
                {
                    throw new BrokerException("请求地址与托管服务绑定的已确认地址不一致，已拒绝代发以防密钥改投泄露", "broker_url_mismatch", 409);
                }
                credential = UnsealApiKey(ownerSid, providerId, bound, stored["envelope"] as Dictionary<string, object>);
            }
        }

        AcquireSlot(ownerSid, false);
        int timeoutMs = 12000;
        if (reqParams.ContainsKey("timeoutMs") && reqParams["timeoutMs"] != null)
        {
            timeoutMs = Math.Max(100, Math.Min(Convert.ToInt32(reqParams["timeoutMs"]), 20000));
        }
        try
        {
            string endpoint = address.TrimEnd('/') + "/models";
            using (var cts = new CancellationTokenSource(timeoutMs))
            using (var req = new HttpRequestMessage(HttpMethod.Get, endpoint))
            {
                req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential);
                HttpResponseMessage resp;
                try
                {
                    resp = await httpClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
                }
                catch (OperationCanceledException)
                {
                    throw new BrokerException("获取模型超时，请稍后重试", "broker_upstream_timeout", 504);
                }
                catch
                {
                    throw new BrokerException("无法连接模型列表接口，请检查地址、网络或重定向", "broker_upstream_unreachable", 502);
                }
                using (resp)
                {
                    int code = (int)resp.StatusCode;
                    if (code >= 300 && code < 400)
                    {
                        throw new BrokerException("无法连接模型列表接口，模型服务发生重定向已被拦截", "broker_redirect_blocked", 502);
                    }
                    if (!resp.IsSuccessStatusCode)
                    {
                        string tip = code == 401 ? "请检查 API Key"
                            : code == 403 ? "当前密钥无权列出模型"
                            : code == 404 ? "请检查 Base URL，或手动添加模型"
                            : code == 429 ? "请求过于频繁，请稍后再试"
                            : "请稍后再试";
                        var errRes = new Dictionary<string, object>();
                        errRes["ok"] = false;
                        errRes["error"] = "获取失败（HTTP " + code + "）· " + tip;
                        return errRes;
                    }
                    byte[] bodyBytes = await ReadBoundedBytesAsync(resp.Content, 2 * 1024 * 1024);
                    Dictionary<string, object> payloadObj = null;
                    ArrayList rows = null;
                    var ser = CreateSerializer();
                    try
                    {
                        object rawObj = ser.DeserializeObject(Encoding.UTF8.GetString(bodyBytes));
                        if (rawObj is object[])
                        {
                            rows = new ArrayList((object[])rawObj);
                        }
                        else if (rawObj is ArrayList)
                        {
                            rows = (ArrayList)rawObj;
                        }
                        else if (rawObj is Dictionary<string, object>)
                        {
                            payloadObj = (Dictionary<string, object>)rawObj;
                            object dataField = payloadObj.ContainsKey("data") ? payloadObj["data"] : (payloadObj.ContainsKey("models") ? payloadObj["models"] : null);
                            if (dataField is object[]) rows = new ArrayList((object[])dataField);
                            else if (dataField is ArrayList) rows = (ArrayList)dataField;
                        }
                    }
                    catch
                    {
                        throw new BrokerException("接口未返回 JSON，请检查 Base URL", "broker_bad_upstream_json", 502);
                    }
                    if (rows == null)
                    {
                        throw new BrokerException("该接口未提供兼容的模型列表，请手动添加", "broker_incompatible_catalog", 502);
                    }
                    var ids = new SortedSet<string>(StringComparer.Ordinal);
                    for (int i = 0; i < rows.Count; i++)
                    {
                        object row = rows[i];
                        string val = "";
                        if (row is string) val = (string)row;
                        else if (row is Dictionary<string, object> && ((Dictionary<string, object>)row).ContainsKey("id"))
                        {
                            val = Convert.ToString(((Dictionary<string, object>)row)["id"]);
                        }
                        val = (val ?? "").Trim();
                        if (string.IsNullOrEmpty(val) || val.Length > 256) continue;
                        if (string.Equals(val, credential, StringComparison.Ordinal) || (credential.Length >= 6 && val.Contains(credential))) continue;
                        bool badChar = false;
                        for (int c = 0; c < val.Length; c++)
                        {
                            char ch = val[c];
                            if (char.IsWhiteSpace(ch) || ch <= 0x1f || ch == 0x7f || ch == '<' || ch == '>') { badChar = true; break; }
                        }
                        if (badChar) continue;
                        ids.Add(val);
                        if (ids.Count > 2000) throw new BrokerException("模型数量过多，请手动添加", "broker_catalog_too_large", 413);
                    }
                    if (ids.Count == 0) throw new BrokerException("未获取到模型，请确认密钥权限或手动添加", "broker_empty_catalog", 400);
                    var okRes = new Dictionary<string, object>();
                    okRes["ok"] = true;
                    okRes["ids"] = new List<string>(ids);
                    okRes["partial"] = payloadObj != null && payloadObj.ContainsKey("has_more") && (payloadObj["has_more"] is bool) && (bool)payloadObj["has_more"];
                    return okRes;
                }
            }
        }
        finally
        {
            credential = "";
            ReleaseSlot(ownerSid, 0);
        }
    }

    static async Task<byte[]> ReadBoundedBytesAsync(HttpContent content, int maxBytes)
    {
        using (Stream s = await content.ReadAsStreamAsync())
        using (var ms = new MemoryStream())
        {
            byte[] buf = new byte[16384];
            int r;
            while ((r = await s.ReadAsync(buf, 0, buf.Length)) > 0)
            {
                if (ms.Length + r > maxBytes)
                {
                    throw new BrokerException("模型列表过大，请手动添加", "broker_catalog_too_large", 413);
                }
                ms.Write(buf, 0, r);
            }
            return ms.ToArray();
        }
    }

    async Task HandleChatCompletionsAsync(
        string reqId,
        string ownerSid,
        bool isolationVerified,
        string isolationReason,
        Dictionary<string, object> reqParams,
        StreamWriter writer,
        object writeLock,
        JavaScriptSerializer ser,
        CancellationToken ct)
    {
        AssertIsolation(isolationVerified, isolationReason);
        if (reqParams.ContainsKey("apiKey"))
        {
            throw new BrokerException("对话代发接口禁止直接传入明文密钥", "broker_raw_key_rejected", 400);
        }
        string providerId = reqParams.ContainsKey("provider") ? Convert.ToString(reqParams["provider"]).Trim() : "";
        if (!AllowedProviders.Contains(providerId))
        {
            throw new BrokerException("托管凭据服务不支持供应商：" + providerId, "broker_invalid_provider", 400);
        }
        string address = reqParams.ContainsKey("baseURL") ? Convert.ToString(reqParams["baseURL"]).Trim() : "";
        ParseBrokerUrl(address);

        var rawBody = reqParams.ContainsKey("body") ? (reqParams["body"] as Dictionary<string, object>) : null;
        if (rawBody == null)
        {
            throw new BrokerException("缺少模型请求内容", "broker_invalid_payload", 400);
        }
        foreach (string key in rawBody.Keys)
        {
            if (!AllowedChatFields.Contains(key))
            {
                throw new BrokerException("托管凭据服务拒绝未允许的请求字段：" + key, "broker_invalid_payload", 400);
            }
        }
        string model = rawBody.ContainsKey("model") ? Convert.ToString(rawBody["model"]).Trim() : "";
        if (string.IsNullOrEmpty(model))
        {
            throw new BrokerException("缺少模型 ID", "broker_invalid_payload", 400);
        }
        var cleanBody = new Dictionary<string, object>(rawBody);
        int wantedMax = maxTokensPerRequest;
        if (cleanBody.ContainsKey("max_tokens") && cleanBody["max_tokens"] != null)
        {
            wantedMax = Math.Max(1, Math.Min(Convert.ToInt32(cleanBody["max_tokens"]), maxTokensPerRequest));
        }
        cleanBody["max_tokens"] = wantedMax;
        string serializedBody = ser.Serialize(cleanBody);
        if (Encoding.UTF8.GetByteCount(serializedBody) > 2 * 1024 * 1024)
        {
            throw new BrokerException("单次模型请求内容过大", "broker_payload_too_large", 413);
        }

        string apiKey = "";
        lock (stateLock)
        {
            var ownerMap = GetOwnerMapLocked(ownerSid, false);
            var stored = ownerMap.ContainsKey(providerId) ? (ownerMap[providerId] as Dictionary<string, object>) : null;
            if (stored == null || !stored.ContainsKey("boundBaseURL") || !stored.ContainsKey("envelope"))
            {
                throw new BrokerException("托管凭据服务中未找到该供应商的密钥，请先录入", "broker_key_missing", 404);
            }
            string bound = Convert.ToString(stored["boundBaseURL"]);
            if (!string.Equals(bound, address, StringComparison.Ordinal))
            {
                throw new BrokerException("当前模型地址与托管服务绑定的已确认地址不一致，已拒绝代发以防密钥改投泄露", "broker_url_mismatch", 409);
            }
            apiKey = UnsealApiKey(ownerSid, providerId, bound, stored["envelope"] as Dictionary<string, object>);
        }

        AcquireSlot(ownerSid, true);
        int reportedTokens = 0;
        int emittedChars = 0;
        var scrubber = new ExactKeyScrubber(apiKey, "<redacted>");

        Action<Dictionary<string, object>> emitChunk = delegate(Dictionary<string, object> chunkObj)
        {
            var wrapper = new Dictionary<string, object>();
            wrapper["id"] = reqId;
            wrapper["type"] = "chunk";
            wrapper["chunk"] = chunkObj;
            WriteFrameLocked(writer, writeLock, ser, wrapper);
        };

        try
        {
            string endpoint = address.TrimEnd('/') + "/chat/completions";
            using (var req = new HttpRequestMessage(HttpMethod.Post, endpoint))
            {
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", apiKey);
                req.Content = new StringContent(serializedBody, Encoding.UTF8, "application/json");
                HttpResponseMessage resp;
                try
                {
                    resp = await httpClient.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
                }
                catch (OperationCanceledException)
                {
                    var ab = new Dictionary<string, object>();
                    ab["type"] = "finish";
                    var r = new Dictionary<string, object>();
                    r["kind"] = "aborted";
                    ab["reason"] = r;
                    emitChunk(ab);
                    return;
                }
                catch (Exception ex)
                {
                    throw new BrokerException("连接模型服务失败：" + scrubber.Scrub(ex.Message), "NETWORK_ERROR", 502);
                }

                using (resp)
                {
                    int status = (int)resp.StatusCode;
                    if (status >= 300 && status < 400)
                    {
                        throw new BrokerException("模型服务返回重定向（HTTP " + status + "），已被托管服务安全拦截", "HTTP_" + status, status);
                    }
                    if (!resp.IsSuccessStatusCode)
                    {
                        string errText = "";
                        try { errText = await resp.Content.ReadAsStringAsync(); } catch { }
                        string detail = scrubber.Scrub(errText);
                        if (detail.Length > 400) detail = detail.Substring(0, 400);
                        throw new BrokerException("模型服务返回 HTTP " + status + (detail.Length > 0 ? "：" + detail : ""), "HTTP_" + status, status);
                    }

                    string contentType = resp.Content.Headers.ContentType != null ? (resp.Content.Headers.ContentType.MediaType ?? "") : "";
                    if (contentType.IndexOf("text/event-stream", StringComparison.OrdinalIgnoreCase) < 0)
                    {
                        string rawJson = await resp.Content.ReadAsStringAsync();
                        var data = ser.Deserialize<Dictionary<string, object>>(rawJson);
                        if (data == null) throw new BrokerException("模型返回了无法解析的响应", "BAD_RESPONSE", 502);
                        if (data.ContainsKey("usage") && data["usage"] is Dictionary<string, object>)
                        {
                            var u = ScrubDict((Dictionary<string, object>)data["usage"], scrubber);
                            if (u.ContainsKey("total_tokens") && u["total_tokens"] != null) reportedTokens = Convert.ToInt32(u["total_tokens"]);
                            var uChunk = new Dictionary<string, object>();
                            uChunk["type"] = "usage";
                            uChunk["usage"] = u;
                            emitChunk(uChunk);
                        }
                        string finish = "stop";
                        var choices = GetList(data, "choices");
                        if (choices != null && choices.Count > 0 && choices[0] is Dictionary<string, object>)
                        {
                            var c0 = (Dictionary<string, object>)choices[0];
                            if (c0.ContainsKey("finish_reason") && c0["finish_reason"] != null) finish = scrubber.Scrub(Convert.ToString(c0["finish_reason"]));
                            var msg = c0.ContainsKey("message") ? (c0["message"] as Dictionary<string, object>) : null;
                            if (msg != null)
                            {
                                if (msg.ContainsKey("content") && msg["content"] is string)
                                {
                                    string safeText = scrubber.Scrub((string)msg["content"]);
                                    if (!string.IsNullOrEmpty(safeText))
                                    {
                                        emittedChars += safeText.Length;
                                        var td = new Dictionary<string, object>();
                                        td["type"] = "text-delta";
                                        td["text"] = safeText;
                                        emitChunk(td);
                                    }
                                }
                                var tcs = GetList(msg, "tool_calls");
                                if (tcs != null)
                                {
                                    for (int idx = 0; idx < tcs.Count; idx++)
                                    {
                                        var call = tcs[idx] as Dictionary<string, object>;
                                        if (call == null) continue;
                                        var fn = call.ContainsKey("function") ? (call["function"] as Dictionary<string, object>) : null;
                                        string safeArgs = scrubber.Scrub(fn != null && fn.ContainsKey("arguments") ? Convert.ToString(fn["arguments"]) : "{}");
                                        emittedChars += safeArgs.Length;
                                        var tc = new Dictionary<string, object>();
                                        tc["type"] = "tool-call-delta";
                                        tc["index"] = idx;
                                        tc["id"] = scrubber.Scrub(call.ContainsKey("id") && call["id"] != null ? Convert.ToString(call["id"]) : ("call_" + idx));
                                        tc["name"] = scrubber.Scrub(fn != null && fn.ContainsKey("name") ? Convert.ToString(fn["name"]) : "");
                                        tc["arguments"] = safeArgs;
                                        emitChunk(tc);
                                    }
                                }
                            }
                        }
                        EmitFinish(emitChunk, finish);
                        return;
                    }

                    // Streaming SSE parsing with exact-key prefix-holdback scrubbing
                    var textScrubber = new ExactKeyScrubber(apiKey, "<redacted>");
                    var toolScrubbers = new Dictionary<int, ExactKeyScrubber>();
                    string sseFinish = null;
                    using (Stream bodyStream = await resp.Content.ReadAsStreamAsync())
                    using (var sseReader = new StreamReader(bodyStream, Encoding.UTF8))
                    {
                        while (!ct.IsCancellationRequested)
                        {
                            string sseLine = await sseReader.ReadLineAsync();
                            if (sseLine == null) break;
                            string trimmed = sseLine.Trim();
                            if (!trimmed.StartsWith("data:", StringComparison.Ordinal)) continue;
                            string payload = trimmed.Substring(5).Trim();
                            if (string.IsNullOrEmpty(payload)) continue;
                            if (string.Equals(payload, "[DONE]", StringComparison.Ordinal)) break;

                            Dictionary<string, object> evt = null;
                            try { evt = ser.Deserialize<Dictionary<string, object>>(payload); } catch { continue; }
                            if (evt == null) continue;
                            if (evt.ContainsKey("error") && evt["error"] is Dictionary<string, object>)
                            {
                                var errObj = (Dictionary<string, object>)evt["error"];
                                string eMsg = errObj.ContainsKey("message") ? Convert.ToString(errObj["message"]) : "模型返回错误";
                                throw new BrokerException(scrubber.Scrub(eMsg), "MODEL_ERROR", 502);
                            }
                            if (evt.ContainsKey("usage") && evt["usage"] is Dictionary<string, object>)
                            {
                                var u = ScrubDict((Dictionary<string, object>)evt["usage"], scrubber);
                                if (u.ContainsKey("total_tokens") && u["total_tokens"] != null) reportedTokens = Convert.ToInt32(u["total_tokens"]);
                                var uChunk = new Dictionary<string, object>();
                                uChunk["type"] = "usage";
                                uChunk["usage"] = u;
                                emitChunk(uChunk);
                            }
                            var choices = GetList(evt, "choices");
                            if (choices == null || choices.Count == 0 || !(choices[0] is Dictionary<string, object>)) continue;
                            var choice = (Dictionary<string, object>)choices[0];
                            var delta = (choice.ContainsKey("delta") ? choice["delta"] : (choice.ContainsKey("message") ? choice["message"] : null)) as Dictionary<string, object>;
                            if (delta != null)
                            {
                                if (delta.ContainsKey("content") && delta["content"] is string)
                                {
                                    string safeText = textScrubber.Push((string)delta["content"]);
                                    if (!string.IsNullOrEmpty(safeText))
                                    {
                                        emittedChars += safeText.Length;
                                        var td = new Dictionary<string, object>();
                                        td["type"] = "text-delta";
                                        td["text"] = safeText;
                                        emitChunk(td);
                                    }
                                }
                                var tcs = GetList(delta, "tool_calls");
                                if (tcs != null)
                                {
                                    for (int i = 0; i < tcs.Count; i++)
                                    {
                                        var call = tcs[i] as Dictionary<string, object>;
                                        if (call == null) continue;
                                        int index = call.ContainsKey("index") && call["index"] != null ? Convert.ToInt32(call["index"]) : 0;
                                        string safeId = call.ContainsKey("id") && call["id"] != null ? scrubber.Scrub(Convert.ToString(call["id"])) : "";
                                        var fn = call.ContainsKey("function") ? (call["function"] as Dictionary<string, object>) : null;
                                        string safeName = fn != null && fn.ContainsKey("name") && fn["name"] != null ? scrubber.Scrub(Convert.ToString(fn["name"])) : "";
                                        string rawArgs = fn != null && fn.ContainsKey("arguments") && fn["arguments"] is string ? (string)fn["arguments"] : "";
                                        ExactKeyScrubber argScrub;
                                        if (!toolScrubbers.TryGetValue(index, out argScrub))
                                        {
                                            argScrub = new ExactKeyScrubber(apiKey, "<redacted>");
                                            toolScrubbers[index] = argScrub;
                                        }
                                        string safeArgs = !string.IsNullOrEmpty(rawArgs) ? argScrub.Push(rawArgs) : "";
                                        if (!string.IsNullOrEmpty(safeId) || !string.IsNullOrEmpty(safeName) || !string.IsNullOrEmpty(safeArgs))
                                        {
                                            emittedChars += safeArgs.Length;
                                            var tc = new Dictionary<string, object>();
                                            tc["type"] = "tool-call-delta";
                                            tc["index"] = index;
                                            tc["id"] = safeId;
                                            tc["name"] = safeName;
                                            tc["arguments"] = safeArgs;
                                            emitChunk(tc);
                                        }
                                    }
                                }
                            }
                            if (choice.ContainsKey("finish_reason") && choice["finish_reason"] != null)
                            {
                                sseFinish = scrubber.Scrub(Convert.ToString(choice["finish_reason"]));
                            }
                        }
                    }

                    string tailText = textScrubber.Flush();
                    if (!string.IsNullOrEmpty(tailText))
                    {
                        emittedChars += tailText.Length;
                        var td = new Dictionary<string, object>();
                        td["type"] = "text-delta";
                        td["text"] = tailText;
                        emitChunk(td);
                    }
                    foreach (var kv in toolScrubbers)
                    {
                        string tailArgs = kv.Value.Flush();
                        if (!string.IsNullOrEmpty(tailArgs))
                        {
                            emittedChars += tailArgs.Length;
                            var tc = new Dictionary<string, object>();
                            tc["type"] = "tool-call-delta";
                            tc["index"] = kv.Key;
                            tc["id"] = "";
                            tc["name"] = "";
                            tc["arguments"] = tailArgs;
                            emitChunk(tc);
                        }
                    }
                    EmitFinish(emitChunk, sseFinish ?? "stop");
                }
            }
        }
        finally
        {
            apiKey = "";
            int est = reportedTokens > 0 ? reportedTokens : Math.Max(1, (serializedBody.Length + emittedChars) / 4);
            ReleaseSlot(ownerSid, est);
        }
    }

    static ArrayList GetList(Dictionary<string, object> dict, string key)
    {
        if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return null;
        if (dict[key] is ArrayList) return (ArrayList)dict[key];
        if (dict[key] is object[]) return new ArrayList((object[])dict[key]);
        return null;
    }

    static Dictionary<string, object> ScrubDict(Dictionary<string, object> input, ExactKeyScrubber scrubber)
    {
        var outDict = new Dictionary<string, object>();
        foreach (var kv in input)
        {
            string k = scrubber.Scrub(kv.Key);
            if (kv.Value is string) outDict[k] = scrubber.Scrub((string)kv.Value);
            else if (kv.Value is Dictionary<string, object>) outDict[k] = ScrubDict((Dictionary<string, object>)kv.Value, scrubber);
            else outDict[k] = kv.Value;
        }
        return outDict;
    }

    static void EmitFinish(Action<Dictionary<string, object>> emitChunk, string stopReason)
    {
        var r = new Dictionary<string, object>();
        if (string.Equals(stopReason, "length", StringComparison.Ordinal))
        {
            r["kind"] = "length";
        }
        else
        {
            r["kind"] = "completed";
            r["stopReason"] = string.IsNullOrEmpty(stopReason) ? "stop" : stopReason;
        }
        var fin = new Dictionary<string, object>();
        fin["type"] = "finish";
        fin["reason"] = r;
        emitChunk(fin);
    }
}

internal sealed class BrokerWindowsService : ServiceBase
{
    BrokerServiceEngine engine;

    public BrokerWindowsService()
    {
        ServiceName = SecurityChecks.ServiceName;
        CanStop = true;
        CanShutdown = true;
        AutoLog = true;
    }

    protected override void OnStart(string[] args)
    {
        SecurityChecks.GrantQueryLimitedInfoOnCurrentProcess(new SecurityIdentifier(WellKnownSidType.InteractiveSid, null));
        string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        string storeDir = Path.Combine(programData, "CUSTCTF", "KeyBroker");
        engine = new BrokerServiceEngine(storeDir);
        engine.Start();
    }

    protected override void OnStop()
    {
        if (engine != null)
        {
            engine.Stop();
            engine = null;
        }
    }

    protected override void OnShutdown()
    {
        OnStop();
        base.OnShutdown();
    }
}

internal static class BrokerProgram
{
    static int Main(string[] args)
    {
        if (args != null)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--client-request", StringComparison.OrdinalIgnoreCase))
                {
                    return ClientBridgeRunner.Run();
                }
            }
        }
        ServiceBase.Run(new BrokerWindowsService());
        return 0;
    }
}
