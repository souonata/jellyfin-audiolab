using System.Globalization;
using Jellyfin.Plugin.AudioLab.Configuration;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.AudioLab;

/// <summary>
/// AudioLab — a 10-band equalizer, loudness normalization and a peak limiter for
/// Jellyfin's web players for music, movies and series.
///
/// The DSP and the interface are JavaScript running in the browser; they have to be,
/// because the audio is decoded there. This plugin exists only to deliver that code:
/// it serves the bundle from an embedded resource and adds one script tag to
/// index.html as the response goes out. Nothing audio-related happens on the server.
///
/// Unofficial. Not affiliated with or endorsed by the Jellyfin project.
/// </summary>
public class AudioLabPlugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public const string ScriptPath = "/AudioLab/script";

    public AudioLabPlugin(IApplicationPaths paths, IXmlSerializer xml) : base(paths, xml)
    {
        Instance = this;
    }

    public static AudioLabPlugin? Instance { get; private set; }

    public override string Name => "AudioLab";

    public override Guid Id => Guid.Parse("32f7ead3-1770-506b-9682-fb75f139b367");

    public override string Description =>
        "Browser-side equalizer, loudness normalization and a peak limiter for web music, movies and series.";

    /// <summary>
    /// The tag injected into index.html.
    ///
    /// NOT `defer`, and not `type="module"` — both are deferred by definition, and the
    /// client has to run during parse. It puts its own &lt;audio class="mediaPlayerAudio"&gt;
    /// into the DOM before jellyfin-web's htmlAudioPlayer looks for one, so that the
    /// element it adopts is already routed through the equalizer. Web Audio's
    /// createMediaElementSource can be called once per element, ever, so arriving late
    /// means arriving never.
    ///
    /// The version query is a cache key. Serving a fixed URL means browsers — and
    /// Jellyfin's own service worker — keep running the previous build straight through
    /// a hard refresh; that cost a real debugging session.
    /// </summary>
    public string BuildScriptTag()
    {
        var version = Version?.ToString(3) ?? "0";
        return string.Format(
            CultureInfo.InvariantCulture,
            "<script src=\"{0}?v={1}\"></script><!--audiolab-->",
            ScriptPath,
            version);
    }

    public IEnumerable<PluginPageInfo> GetPages() => new[]
    {
        new PluginPageInfo
        {
            Name = Name,
            EmbeddedResourcePath = $"{GetType().Namespace}.Configuration.configPage.html",
        },
    };
}
