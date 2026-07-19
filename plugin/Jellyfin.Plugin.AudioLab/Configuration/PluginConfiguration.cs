using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.AudioLab.Configuration;

public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>
    /// Turns the request-time injection off without uninstalling. An escape hatch that
    /// matters: if a future jellyfin-web reshuffles the DOM anchors the client relies
    /// on, a user needs a way to stop it that does not require shell access.
    /// </summary>
    public bool DisableScriptInjection { get; set; }
}
