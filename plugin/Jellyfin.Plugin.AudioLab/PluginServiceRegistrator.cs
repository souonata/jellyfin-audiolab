using Jellyfin.Plugin.AudioLab.Services;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Plugins;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace Jellyfin.Plugin.AudioLab;

public class PluginServiceRegistrator : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection services, IServerApplicationHost host)
    {
        // IStartupFilter is how a plugin gets middleware into the host pipeline.
        services.AddSingleton<IStartupFilter, ScriptInjectionStartupFilter>();
    }
}
