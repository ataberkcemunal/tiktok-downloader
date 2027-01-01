# TikTok Downloader

Save videos, photo posts, stories and profile pictures from TikTok in your browser.
The script selects the highest-quality video it can download from the web player.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/tiktok-feed-dark.webp">
    <img src="assets/tiktok-feed-light.webp" width="100%" alt="TikTok Downloader showing 1080p video quality label below Share and single-slide plus All 3 buttons on a photo post">
  </picture>
</p>

**On TikTok.** Download buttons sit directly below Share — displaying the highest-ranked video quality (`1080p`) on videos, and both current-slide (`1/3`, pink when saved) and **All** buttons on multi-photo posts. Shown with synthetic sample media.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/).
2. [Install TikTok Downloader](https://raw.githubusercontent.com/ataberkcemunal/tiktok-downloader/main/tiktok-downloader.user.js) and confirm in Tampermonkey.
3. Reload TikTok. Allow pop-ups on TikTok if the gallery or picture viewer does not open.

## Download media

| Where | What to do |
| --- | --- |
| Feed or video page | Look below Share. Hover over Save to see the video quality. |
| Photo post | Save the current photo or choose **All** to save every photo separately. |
| Profile, search or explore grid | Hover over a thumbnail. For photo posts, the button saves every photo. |
| Viewer opened from a grid | Look beside Favourites. |
| Story | Look beside Share. |
| Profile picture | Download the largest available image or open it in a new tab. Click to zoom. When the download button appears, press `S` to save. |

Files follow the pattern `username (Display Name) - caption - id`.

## Browse a profile

<p align="center">
  <img src="assets/tiktok-gallery.webp" width="100%" alt="TikTok Downloader All posts profile gallery showing multi-photo posts side by side, 1080p video card, and Only photo posts filter">
</p>

Select **All posts** at the end of the profile tabs. Scroll to load more posts.
Each card links to the original post and shows its video or photos with download controls.
Click a photo, or **Enlarge** on a video, to view it large. Then use these controls:

| Control | Action |
| --- | --- |
| `←` `→` | Previous or next photo or video |
| `↑` `↓` | Previous or next post |
| `Space` | Play or pause the video |
| `S` | Download |
| Click, mouse wheel or pinch | Zoom a photo; drag to move it |
| `Esc` | Close |

Select **Only photo posts** to hide videos.

If TikTok pauses loading and shows a puzzle, solve it on the TikTok page.
The gallery retries automatically.

## Video quality and compatibility

The script ranks video versions by pixel count, then bitrate, then codec, preferring H.265
on a tie. It tries the next version if a download fails. Web player versions can be available
without a watermark. Resolution and available formats vary by post.

If your player cannot decode H.265, set `tiktokDownloader.codec` to `h264` in TikTok’s
local storage using your browser’s developer tools, then reload. This filters the ranked
versions and may reduce resolution. Remove the setting and reload to restore automatic
selection. The web player URL remains a fallback.

## Download history

Saved items turn pink. Click again to download another copy. Story markers expire after
a day. Open **Downloads** in Tampermonkey to search recent and older entries by account
or caption, reopen a post, or forget a download. Forgetting clears the marker and keeps
the file on disk. History is stored in Tampermonkey.

## Disclaimer

- This is an independent project. It is not affiliated with, endorsed by or sponsored by TikTok or ByteDance.
  Product names and trademarks belong to their owners and are used only to describe compatibility.
- The script does not grant you any rights to the content you save. Save only your own content or
  content you have permission or another legal right to save. Do not republish or sell other
  people's work without permission.
- You are responsible for how you use the script, including compliance with copyright and privacy
  law and with TikTok's terms. Using it may breach those terms and lead to limits on your account.
- The script is provided "as is", without warranty, as described in the [MIT License](LICENSE).
- Rights holders can report concerns about this repository by opening an
  [issue](https://github.com/ataberkcemunal/tiktok-downloader/issues).

[MIT License](LICENSE)
