"""Read a local PDF or legacy Excel table from stdin without running macros."""
import contextlib
import io
import json
import sys


def extract(data, kind):
    if kind == "pdf":
        import pymupdf
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            if doc.needs_pass or len(doc) > 500:
                raise ValueError("需要可读取的分卷报表")
            for index, page in enumerate(doc):
                with contextlib.redirect_stdout(io.StringIO()):
                    tables = page.find_tables().tables
                for n, table in enumerate(tables):
                    yield {"page": index + 1, "table": n + 1, "rows": table.extract()}
                if not tables:
                    yield {"page": index + 1, "rows": []}
    elif kind == "xls":
        import xlrd
        with xlrd.open_workbook(file_contents=data, on_demand=True) as book:
            for sheet in book.sheets():
                if sheet.nrows * sheet.ncols > 600000:
                    raise ValueError("报表过大")
                yield {"sheet": sheet.name, "rows": [sheet.row_values(i) for i in range(sheet.nrows)]}
    else:
        raise ValueError("未知格式")


if __name__ == "__main__":
    raw = sys.stdin.buffer.read(32 * 1024 * 1024 + 1)
    if len(raw) > 32 * 1024 * 1024:
        raise ValueError("报表过大")
    with contextlib.redirect_stdout(io.StringIO()):
        results = list(extract(raw, sys.argv[1]))
    print(json.dumps(results, ensure_ascii=False, allow_nan=False))
