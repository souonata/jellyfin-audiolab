using System.Text;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.AudioLab.Services;

/// <summary>
/// Adds AudioLab's script tag to jellyfin-web's index.html as the response is written,
/// via middleware registered through IStartupFilter.
///
/// WHY NOT PATCH THE FILE ON DISK. That was this project's first approach and it has
/// three defects, all of them measured rather than assumed: index.html is not a dpkg
/// conffile, so `apt upgrade jellyfin-web` replaces it and the patch vanishes with no
/// warning; a container image update does the same; and most Jellyfin installs are
/// Docker, where the web folder is not writable at all. Rewriting the response instead
/// leaves the installation untouched — nothing to reinject after an upgrade, and
/// uninstalling is byte-exact by construction rather than by careful cleanup.
///
/// The middleware is deliberately timid. It touches only the web app shell, only for
/// GET, only for a 200 text/html body, and on any failure serves the original bytes.
/// A media server that will not play music because an equalizer plugin threw is a far
/// worse outcome than an equalizer that fails to appear.
/// </summary>
public class ScriptInjectionStartupFilter : IStartupFilter
{
    private readonly ILogger<ScriptInjectionStartupFilter> _logger;
    private int _loggedOnce;

    public ScriptInjectionStartupFilter(ILogger<ScriptInjectionStartupFilter> logger)
    {
        _logger = logger;
    }

    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next)
    {
        return app =>
        {
            // Registered before next(app) so this sits outermost: dropping
            // Accept-Encoding below then reliably yields an uncompressed body to read.
            app.Use(InvokeAsync);
            next(app);
        };
    }

    private async Task InvokeAsync(HttpContext context, Func<Task> nextMiddleware)
    {
        if (!IsIndexRequest(context.Request.Path.Value)
            || !HttpMethods.IsGet(context.Request.Method)
            || (AudioLabPlugin.Instance?.Configuration.DisableScriptInjection ?? true))
        {
            await nextMiddleware().ConfigureAwait(false);
            return;
        }

        // Make the downstream handler produce something rewritable: no compression, and
        // no 206 partial response (which would go out un-injected with a wrong length).
        context.Request.Headers.Remove("Accept-Encoding");
        context.Request.Headers.Remove("Range");
        context.Request.Headers.Remove("If-Range");

        var originalBody = context.Response.Body;
        using var buffer = new MemoryStream();
        context.Response.Body = buffer;
        try
        {
            await nextMiddleware().ConfigureAwait(false);
        }
        catch
        {
            // Not ours to swallow. The real stream has had nothing written to it, so the
            // host's error handling still works; flushing the partial buffer here would
            // commit a truncated body under a 200.
            context.Response.Body = originalBody;
            throw;
        }

        context.Response.Body = originalBody;
        buffer.Seek(0, SeekOrigin.Begin);

        var isHtml = context.Response.StatusCode == 200
            && (context.Response.ContentType?.Contains("text/html", StringComparison.OrdinalIgnoreCase) ?? false);
        if (!isHtml)
        {
            await buffer.CopyToAsync(originalBody).ConfigureAwait(false);
            return;
        }

        string html;
        using (var reader = new StreamReader(buffer, Encoding.UTF8, true, 1024, leaveOpen: true))
        {
            html = await reader.ReadToEndAsync().ConfigureAwait(false);
        }

        try
        {
            var plugin = AudioLabPlugin.Instance;
            // Idempotent, and keyed on the endpoint rather than a comment marker so it
            // also recognises a tag left behind by the older shell installer.
            var already = html.Contains(AudioLabPlugin.ScriptPath, StringComparison.OrdinalIgnoreCase);
            var bodyClose = html.LastIndexOf("</body>", StringComparison.OrdinalIgnoreCase);

            if (plugin is not null && !already && bodyClose >= 0)
            {
                html = html[..bodyClose] + plugin.BuildScriptTag() + "\n" + html[bodyClose..];
                if (Interlocked.Exchange(ref _loggedOnce, 1) == 0)
                {
                    _logger.LogInformation("AudioLab: client script injected into index.html at request time.");
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "AudioLab: injection failed; serving the original index.html unchanged.");
        }

        var bytes = Encoding.UTF8.GetBytes(html);
        context.Response.ContentType = "text/html;charset=utf-8";
        context.Response.ContentLength = bytes.Length;
        // The body is not the one the static handler measured, so its validators lie.
        context.Response.Headers.Remove("ETag");
        context.Response.Headers.Remove("Last-Modified");
        context.Response.Headers.Remove("Accept-Ranges");
        await originalBody.WriteAsync(bytes).ConfigureAwait(false);
    }

    // EndsWith rather than equality, so this stays correct when Jellyfin is hosted under
    // a base-url prefix such as /jellyfin/web/.
    private static bool IsIndexRequest(string? path) =>
        !string.IsNullOrEmpty(path)
        && (path.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/web/", StringComparison.OrdinalIgnoreCase)
            || path.Equals("/web", StringComparison.OrdinalIgnoreCase));
}
