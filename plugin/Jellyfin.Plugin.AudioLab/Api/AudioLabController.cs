using System.Net.Mime;
using System.Reflection;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.AudioLab.Api;

/// <summary>
/// Serves the client bundle.
/// </summary>
[ApiController]
[Route("AudioLab")]
public class AudioLabController : ControllerBase
{
    private static readonly string ResourceName =
        typeof(AudioLabPlugin).Namespace + ".Resources.audiolab.js";

    /// <summary>
    /// AllowAnonymous is required, not lazy: the tag sits in index.html, which the
    /// browser fetches before anyone has signed in. Behind auth the script would 401 on
    /// the login page and the equalizer would appear only after a second reload — or
    /// never. The response is a static, public asset with no user data in it.
    /// </summary>
    [HttpGet("script")]
    [AllowAnonymous]
    public ActionResult GetClientScript()
    {
        var assembly = Assembly.GetExecutingAssembly();
        using var stream = assembly.GetManifestResourceStream(ResourceName);
        if (stream is null)
        {
            // Only reachable if the build produced a DLL without the bundle. Say so
            // plainly instead of returning an empty 200 that looks like it worked.
            return NotFound($"embedded resource {ResourceName} is missing from the plugin assembly");
        }

        using var reader = new StreamReader(stream);
        var js = reader.ReadToEnd();

        // Immutable: every build is served under its own ?v=, so the bytes behind a
        // given URL never change and the browser never needs to revalidate.
        Response.Headers.CacheControl = "public, max-age=31536000, immutable";
        return Content(js, "application/javascript; charset=utf-8");
    }
}
