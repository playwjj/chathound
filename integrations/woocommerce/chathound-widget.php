<?php
/**
 * Plugin Name: ChatHound Widget
 * Description: Adds the ChatHound live-chat widget to your WooCommerce / WordPress store. Self-hosted support desk: https://github.com/playwjj/chathound
 * Version: 1.1.0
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
            $previous = get_option(CHATHOUND_WIDGET_OPTION, []);
            $secret = isset($input['secret']) ? trim((string) $input['secret']) : '';
            // An empty field keeps the stored secret (it is never echoed back into the form).
            if ($secret === '') {
                $secret = (string) ($previous['secret'] ?? '');
            }
            if (!empty($input['clear_secret'])) {
                $secret = '';
            }
            return ['url' => rtrim($url, '/'), 'key' => $key, 'secret' => $secret];
        },
        'default' => ['url' => '', 'key' => '', 'secret' => ''],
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
                <tr>
                    <th scope="row"><label for="chathound-secret"><?php esc_html_e('Identity secret (optional)', 'chathound-widget'); ?></label></th>
                    <td>
                        <input id="chathound-secret" class="regular-text" type="password" autocomplete="off" name="<?php echo esc_attr(CHATHOUND_WIDGET_OPTION); ?>[secret]" value=""
                               placeholder="<?php echo !empty($settings['secret']) ? esc_attr__('Saved; leave empty to keep', 'chathound-widget') : ''; ?>">
                        <?php if (!empty($settings['secret'])) : ?>
                            <label><input type="checkbox" name="<?php echo esc_attr(CHATHOUND_WIDGET_OPTION); ?>[clear_secret]" value="1"> <?php esc_html_e('Remove', 'chathound-widget'); ?></label>
                        <?php endif; ?>
                        <p class="description"><?php esc_html_e('With it, logged-in customers are verified in the chat, so the assistant can answer order questions. Generate it in ChatHound under Channels → your website chat → Identity verification.', 'chathound-widget'); ?></p>
                    </td>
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
    $secret = (string) ($settings['secret'] ?? '');
    $user = wp_get_current_user();
    if ($secret !== '' && $user && $user->exists() && is_email($user->user_email)) {
        // Signed identity: valid for 12 hours; ChatHound rejects anything else as unverified.
        $email = strtolower(trim($user->user_email));
        $expires = time() + 12 * HOUR_IN_SECONDS;
        $identity = [
            'email' => $email,
            'name' => $user->display_name,
            'expires' => $expires,
            'identifierHash' => hash_hmac('sha256', $email . ':' . $expires, $secret),
        ];
        printf("<script>window.ChatHoundSettings = { identity: %s };</script>\n", wp_json_encode($identity, JSON_HEX_TAG | JSON_HEX_AMP));
    }
    printf(
        '<script src="%s" data-channel="%s" async></script>' . "\n",
        esc_url($url . '/widget/widget.js'),
        esc_attr($key)
    );
});
