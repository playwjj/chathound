# ChatHound Widget for WooCommerce / WordPress

Single-file plugin that injects the ChatHound chat widget into every
front-end page. No build step, no dependencies.

## Install

1. Download `chathound-widget.php` from this folder.
2. In WordPress admin: **Plugins → Add New → Upload Plugin**, choose the
   file, install and activate. (Or copy it to `wp-content/plugins/`.)
3. In ChatHound: **Settings → Channels → your website chat → WooCommerce**
   tab — copy the **ChatHound URL** and **Channel key**.
4. In WordPress: **Settings → ChatHound**, paste both values, save.
5. Open your storefront: the chat bubble appears (position/color/greeting
   are controlled from ChatHound channel settings).

To remove: deactivate and delete the plugin; the two settings are stored in
the `chathound_widget_settings` option.
