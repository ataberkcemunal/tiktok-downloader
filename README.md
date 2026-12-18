# TikTok Downloader

Save videos, photo posts, stories and profile pictures from TikTok in your browser.
The script selects the highest-quality video it can download from the web player.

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

Select **All posts** at the end of the profile tabs. Scroll to load more posts.
Each card links to the original post and shows its video or photos with download controls.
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

Use this script only for content you have permission to save. Respect creators’ rights
and TikTok’s terms. This project is independent of TikTok.

[MIT License](LICENSE)
