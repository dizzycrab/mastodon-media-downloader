# Mastodon Media Downloader

Userscript that adds a download button to Mastodon posts. Grabs media in original quality, zips multi-image posts, and remembers what you've already saved.

Works on any Mastodon instance — the script detects the web UI at runtime, so there's no domain list to maintain.

![license](https://img.shields.io/badge/license-MIT-green)

## Features

- Download button in the action bar of every post with media (timelines, threads, post pages)
- Corner download button on every tile in a profile's **Media** tab
- Always fetches the **original** file via the Mastodon API, not the resized preview
- Posts with multiple attachments are packaged into a single **ZIP**
- Remembers downloaded posts — a green ✓ stays on anything you've grabbed before, across sessions and devices views (timeline, post page, media grid, boosts)
- Live progress on the button while fetching
- Boosts download the original post's media
- Works with followers-only posts you can see (uses your own session)

## Filename format

```
[War and Peas 🧿 (@warandpeas)] 116845491785430382.png
[War and Peas 🧿 (@warandpeas)] 116845491785430382.zip
```

`[Display Name (@user)] postID`, with `_1`, `_2`, ... suffixes for files inside a ZIP. Emoji in display names are kept; filesystem-unsafe characters are stripped.

## Install

1. Install a userscript manager: [Violentmonkey](https://violentmonkey.github.io/) or [Tampermonkey](https://www.tampermonkey.net/)
2. Install the script: [mastodon-media-downloader.user.js](https://github.com/dizzycrab/mastodon-media-downloader/raw/main/mastodon-media-downloader.user.js)
3. Open any Mastodon instance and look for the ⤓ button on posts with media

## Why does it match every site?

Mastodon is federated, so there's no single domain to target. The script matches `*://*/*`, checks whether the page is actually the Mastodon web UI, and exits immediately if not — it does nothing on other sites.

If you'd rather limit it, edit the script header and replace the catch-all match with your instance(s):

```
// @match https://mastodon.social/*
// @match https://your.instance/*
```

## Permissions

| Grant | Used for |
|---|---|
| `GM_xmlhttpRequest` | fetching media from the instance's CDN (cross-origin) |
| `GM_download` | saving files reliably, even after several seconds of fetching/zipping |
| `GM_getValue` / `GM_setValue` | the persistent "already downloaded" history |

The download history is capped at the 5000 most recent post IDs. To clear it, delete the `mmd_downloaded_v1` value in your userscript manager's storage tab for this script.

## Compatibility

Tested on mastodon.social with Firefox + Violentmonkey. Should work on Tampermonkey and Chromium browsers too. Forks like glitch-soc mostly share the same markup, but if buttons don't show up on your instance, [open an issue](https://github.com/dizzycrab/mastodon-media-downloader/issues) with the instance name and version.

Uses [fflate](https://github.com/101arrowz/fflate) for zipping (loaded via `@require`).

## License

MIT
