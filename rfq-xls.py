"""Write the editable Excel 97-2003 alternative using native BIFF bitmap records."""
import base64
import io
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / ".rfq-python"))
from PIL import Image
import xlwt


def make_workbook(data):
    lines = data["lines"]
    columns = len(data['width'])
    if columns not in (5, 6) or len(lines) > 65536 or any(len(row) != columns for row in lines):
        raise ValueError("Invalid RFQ dimensions")
    book = xlwt.Workbook()
    sheet = book.add_sheet("RFQ")
    book.set_colour_RGB(0x21, 255, 192, 0)
    base = "font: name Arial, height 200; alignment: wrap on, vert centre"
    grid = "; borders: left thin, right thin, top thin, bottom thin"
    styles = [xlwt.easyxf(s) for s in (
        base, "font: name Arial, bold on, height 280; alignment: horiz centre, vert centre",
        "font: name Arial, bold on; pattern: pattern solid, fore_colour 0x21; alignment: horiz centre, vert centre, wrap on" + grid,
        base + ", horiz centre" + grid, base + grid,
        "font: name Arial, bold on; alignment: wrap on, vert centre")]
    for col, width in enumerate(data["width"]):
        sheet.col(col).width = round(width * 256)
    merged = {}
    covered = set()
    for address in data["merged"]:
        m = re.fullmatch(r"([A-F])(\d+):([A-F])(\d+)", address)
        if not m or m[2] != m[4]:
            raise ValueError("Invalid merged range")
        row, first, last = int(m[2])-1, ord(m[1])-65, ord(m[3])-65
        merged[row, first] = last
        covered.update((row, col) for col in range(first+1,last+1))
    for row, values in enumerate(lines):
        sheet.row(row).height_mismatch = True
        sheet.row(row).height = round(20*data["rowHeights"].get(str(row+1), 24))
        for col, value in enumerate(values):
            if (row, col) in covered:
                continue
            key = chr(65+col) + str(row+1)
            style = styles[data["styleCells"].get(key, 0)]
            if (row, col) in merged:
                sheet.write_merge(row, row, col, merged[row, col], value, style)
            else:
                sheet.write(row, col, value, style)
    pixel_count = 0
    for picture in data["pictures"]:
        prefix, encoded = picture["source"].split(",", 1)
        if prefix != "data:image/png;base64":
            raise ValueError("Invalid embedded picture")
        with Image.open(io.BytesIO(base64.b64decode(encoded, validate=True))) as image:
            if image.format != "PNG" or max(image.size)>1024:
                raise ValueError("Unexpected picture format or dimensions")
            pixel_count += image.width * image.height
            if pixel_count > 16_000_000:
                raise ValueError("Compatibility workbook exceeds the picture limit")
            rgba = image.convert("RGBA")
            rgb = Image.new("RGB", rgba.size, "white")
            rgb.paste(rgba, mask=rgba.getchannel("A"))
            bitmap = io.BytesIO()
            rgb.save(bitmap, format="BMP")
            sheet.insert_bitmap_data(bitmap.getvalue(), picture["row"], picture["column"], 3, 3,
                                     picture["cx"]/9525/rgb.width, picture["cy"]/9525/rgb.height)
    sheet.paper_size_code = 9
    sheet.portrait = True
    sheet.fit_width_to_pages = 1
    sheet.fit_height_to_pages = 0
    sheet.fit_num_pages = True
    sheet.horz_page_breaks = [(row, 0, 255) for row in data["breaks"]]
    book.save(sys.stdout.buffer)


if __name__ == "__main__":
    make_workbook(json.load(sys.stdin))
