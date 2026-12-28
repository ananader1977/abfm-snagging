"""Generate a bounded preview without modifying the stored original."""
import io
import pathlib
import sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / ".rfq-python"))
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = 30_000_000
with Image.open(io.BytesIO(sys.stdin.buffer.read(25 * 1024 * 1024 + 1))) as image:
    if image.width * image.height > Image.MAX_IMAGE_PIXELS:
        raise ValueError("Photo dimensions too large")
    image.draft("RGB", (480, 480))
    image = ImageOps.exif_transpose(image)
    image.thumbnail((320, 320))
    if image.mode != "RGB":
        image = image.convert("RGB")
    result = io.BytesIO()
    image.save(result, format="JPEG", quality=65, optimize=True)
    sys.stdout.buffer.write(result.getvalue())
