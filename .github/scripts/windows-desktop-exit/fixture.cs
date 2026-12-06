// Built only inside the disposable runner profile. No settings, accounts or tools.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;

class Fixture
{
    // Longer than the entire desktop observation window. Expiry cannot count as success.
    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--member")
        {
            Thread.Sleep(180000);
            return 1;
        }
        if (args.Length != 3 || args[0] != "serve" || args[1] != "--hostname=127.0.0.1" ||
            !args[2].StartsWith("--port=")) return 1;
        int port = Int32.Parse(args[2].Substring(7));
        if (port < 1024 || port > 65535) return 1;
        string origin = "http://127.0.0.1:" + port;
        byte[] menu = File.ReadAllBytes("menu.json");
        using (var deadline = new Timer(_ => Environment.Exit(1), null, 180000, Timeout.Infinite))
        using (var listener = new HttpListener())
        using (var self = Process.GetCurrentProcess())
        {
            listener.Prefixes.Add(origin + "/");
            listener.Start();
            var start = new ProcessStartInfo(self.MainModule.FileName, "--member")
                { UseShellExecute = false, CreateNoWindow = true };
            start.EnvironmentVariables.Clear();
            start.EnvironmentVariables["SystemRoot"] = Environment.GetEnvironmentVariable("SystemRoot");
            using (var member = Process.Start(start))
            using (var file = new FileStream("pair.json", FileMode.CreateNew))
            using (var report = new StreamWriter(file))
                report.Write("[{0},{1}]", self.Id, member.Id);
            Console.WriteLine("opencode server listening on " + origin);
            while (true)
            {
                var context = listener.GetContext();
                if (context.Request.HttpMethod != "GET")
                {
                    File.WriteAllText("unexpected-write", "");
                    return 1;
                }
                if (context.Request.Url.AbsolutePath == "/provider")
                {
                    context.Response.ContentType = "application/json";
                    context.Response.Close(menu, false);
                }
                else
                {
                    context.Response.StatusCode = 404;
                    context.Response.Close();
                }
            }
        }
    }
}
