<?php
/**
 * Plugin Name: ChatHound Widget
 * Description: Adds the ChatHound live-chat widget to your WooCommerce / WordPress store. Self-hosted support desk: https://github.com/playwjj/chathound
 * Version: 1.0.0
 * Author: ChatHound
 * License: MIT
 * Text Domain: chathound-widget
 */

if (!defined('ABSPATH')) {
    exit;
}

const CHATHOUND_WIDGET_OPTION = 'chathound_widget_settings';

/** Settings page: Settings → ChatHound (ChatHound URL + channel key). */
add_action('admin_menu', function () {
    add_options_page(
        __('ChatHound Widget', 'chathound-widget'),
        __('ChatHound', 'chathound-widget'),
        'manage_options',
        'chathound-widget',
        'chathound_widget_settings_page'
    );
});

add_action('admin_init', function () {
    register_setting('chathound_widget', CHATHOUND_WIDGET_OPTION, [
        'type' => 'array',
        'sanitize_callback' => function ($input) {
            $url = isset($input['url']) ? esc_url_raw(trim((string) $input['url'])) : '';
            $key = isset($input['key']) ? sanitize_text_field(trim((string) $input['key'])) : '';
            return ['url' => rtrim($url, '/'), 'key' => $key];
        },
        'default' => ['url' => '', 'key' => ''],
    ]);
});

function chathound_widget_settings_page() {
    if (!current_user_can('manage_options')) {
        return;
    }
    $settings = get_option(CHATHOUND_WIDGET_OPTION, ['url' => '', 'key' => '']);
    ?>
    <div class="wrap">
        <h1><?php esc_html_e('ChatHound Widget', 'chathound-widget'); ?></h1>
        <p><?php esc_html_e('In ChatHound, open Settings → Channels → your website chat → WooCommerce tab and copy the two values here.', 'chathound-widget'); ?></p>
        <form method="post" action="options.php">
            <?php settings_fields('chathound_widget'); ?>
            <table class="form-table" role="presentation">
                <tr>
                    <th scope="row"><label for="chathound-url"><?php esc_html_e('ChatHound URL', 'chathound-widget'); ?></label></th>
                    <td><input id="chathound-url" class="regular-text" type="url" name="<?php echo esc_attr(CHATHOUND_WIDGET_OPTION); ?>[url]"
                               value="<?php echo esc_attr($settings['url'] ?? ''); ?>" placeholder="https://help.yourstore.com"></td>
                </tr>
                <tr>
                    <th scope="row"><label for="chathound-key"><?php esc_html_e('Channel key', 'chathound-widget'); ?></label></th>
                    <td><input id="chathound-key" class="regular-text" type="text" name="<?php echo esc_attr(CHATHOUND_WIDGET_OPTION); ?>[key]"
                               value="<?php echo esc_attr($settings['key'] ?? ''); ?>" placeholder="wg_..."></td>
                </tr>
            </table>
            <?php submit_button(); ?>
        </form>
    </div>
    <?php
}

/** Inject the widget script in the footer of every front-end page. */
add_action('wp_footer', function () {
    if (is_admin()) {
        return;
    }
    $settings = get_option(CHATHOUND_WIDGET_OPTION, ['url' => '', 'key' => '']);
    $url = rtrim((string) ($settings['url'] ?? ''), '/');
    $key = (string) ($settings['key'] ?? '');
    if ($url === '' || $key === '') {
        return;
    }
    printf(
        '<script src="%s" data-channel="%s" async></script>' . "\n",
        esc_url($url . '/widget/widget.js'),
        esc_attr($key)
    );
});
