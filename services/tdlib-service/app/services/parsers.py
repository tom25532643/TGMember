def is_image_document(document: dict) -> bool:
    mime = (document.get("mime_type") or "").lower()
    if mime in {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "image/bmp"}:
        return True
    return mime in {"", "application/octet-stream"} and (
        document.get("file_name") or ""
    ).lower().endswith((".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif", ".bmp"))


def parse_message(message: dict) -> dict:
    content = message.get("content") or {}
    content_type = content.get("@type")

    result = {
        "id": str(message.get("id")),
        "chat_id": str(message.get("chat_id")),
        "date": message.get("date"),
        "sender_id": ((message.get("sender_id") or {}).get("user_id")),
        "is_outgoing": message.get("is_outgoing", False),
        "content_type": content_type,
        "text": "",
        "media": None,
    }

    if content_type == "messageText":
        text_obj = content.get("text") or {}
        result["text"] = text_obj.get("text", "")

    elif content_type == "messageSticker":
        sticker = content.get("sticker") or {}
        file = sticker.get("sticker") or {}
        thumb = sticker.get("thumbnail") or {}
        sticker_format = (sticker.get("format") or {}).get("@type")
        result["media"] = {
            "type": "sticker",
            "format": {
                "stickerFormatWebp": "webp",
                "stickerFormatWebm": "webm",
                "stickerFormatTgs": "tgs",
            }.get(sticker_format, "unknown"),
            "file_id": file.get("id"),
            "thumbnail_id": (thumb.get("file") or {}).get("id"),
            "width": sticker.get("width"),
            "height": sticker.get("height"),
            "emoji": sticker.get("emoji") or "",
        }

    elif content_type == "messageDocument":
        document = content.get("document") or {}
        file = document.get("document") or {}
        result["text"] = (content.get("caption") or {}).get("text") or ""
        result["media"] = {
            "type": "document",
            "file_name": document.get("file_name") or "",
            "mime_type": document.get("mime_type") or "",
            "size": file.get("size") or None,
        }
        if is_image_document(document):
            thumb = document.get("thumbnail") or {}
            result["media"].update({
                "is_image": True,
                "file_id": file.get("id"),
                "thumbnail_id": (thumb.get("file") or {}).get("id"),
                "width": thumb.get("width"),
                "height": thumb.get("height"),
            })

    elif content_type == "messagePhoto":
        photo = content.get("photo") or {}
        sizes = photo.get("sizes") or []

        best_file = None

        if sizes:
            # 取最大張，通常最後一個最大
            best = sizes[-1]
            best_file = best.get("photo") or {}

        caption = content.get("caption") or {}

        result["text"] = caption.get("text") or ""
        result["media"] = {
            "type": "photo",
            "file_id": best_file.get("id") if best_file else None,
            "width": best.get("width") if sizes else None,
            "height": best.get("height") if sizes else None,
        }

    elif content_type == "messageVideo":
        video = content.get("video") or {}
        file_obj = video.get("video") or {}

        result["media"] = {
            "type": "video",
            "file_id": file_obj.get("id"),
            "duration": video.get("duration"),
            "width": video.get("width"),
            "height": video.get("height"),
        }

        caption = content.get("caption") or {}
        result["text"] = caption.get("text", "")

    # Telegram offsets are UTF-16 code units, also used by JS String.slice.
    formatted = (content.get("text") if content_type == "messageText" else content.get("caption")) or {}
    links = []
    for entity in formatted.get("entities") or []:
        kind = entity.get("type") or {}
        if kind.get("@type") in {"textEntityTypeUrl", "textEntityTypeTextUrl"}:
            links.append({
                "offset": entity.get("offset"),
                "length": entity.get("length"),
                "url": kind.get("url") if kind["@type"] == "textEntityTypeTextUrl" else None,
            })
    if links:
        result["links"] = links

    buttons = []
    for row in (message.get("reply_markup") or {}).get("rows") or []:
        for button in row:
            action = button.get("type") or {}
            if action.get("@type") == "inlineKeyboardButtonTypeUrl":
                buttons.append({"text": button.get("text"), "url": action.get("url")})
    if buttons:
        result["url_buttons"] = buttons
    return result

def parse_message_preview(msg: dict | None) -> dict | None:
    if not msg:
        return None

    content = msg.get('content', {})
    content_type = content.get('@type')

    text = ""
    is_image = False

    if content_type == 'messageText':
        text = content.get('text', {}).get('text')

    elif content_type == 'messagePhoto':
        is_image = True
        text = (content.get('caption') or {}).get('text') or '[Photo]'

    elif content_type == 'messageDocument':
        document = content.get('document') or {}
        is_image = is_image_document(document)
        text = ((content.get('caption') or {}).get('text') if is_image else None)
        text = text or document.get('file_name') or '[Document]'

    elif content_type == 'messageSticker':
        text = (content.get('sticker') or {}).get('emoji') or '[Sticker]'

    elif content_type == 'messageVoiceNote':
        text = '[Voice]'

    else:
        text = f'[{content_type}]'

    return {
        'id': msg.get('id'),
        'is_image': is_image,
        'date': msg.get('date'),
        'content_type': content_type,
        'text': text,
        'is_outgoing': bool(msg.get('is_outgoing', False)),
    }
