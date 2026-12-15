import csv

input_file = r"C:\Users\Ohm\.t3\userdata\attachments\f559723b-fa96-441a-ab46-f99f2dd64c9e-7d30c503-2e1e-4431-b274-196db699c634-csv.csv"
output_file = input_file.replace(".csv", "_split.csv")

with open(input_file, 'r', newline='', encoding='utf-8') as f:
    reader = csv.reader(f)
    headers = next(reader)
    
    # Find where City/Location is
    col_idx = headers.index("City / Location")
    
    # New header structure: before City/Location + [City, Location] + after City/Location
    before = headers[:col_idx]  # columns before City/Location
    after = headers[col_idx + 1:]  # columns after City/Location
    
    new_headers = before + ["City", "Location"] + after
    city_idx = len(before)  # index of City in new row
    location_idx = len(before) + 1  # index of Location in new row

    # Read all data rows
    data_rows = list(reader)

rows = [new_headers]

for row in data_rows:
    cell = row[col_idx]
    # Split on " • " separator
    if " • " in cell:
        parts = cell.split(" • ", 1)
        new_row = before + [parts[0].strip(), parts[1].strip()] + after
    else:
        new_row = before + [cell.strip(), ""] + after
    rows.append(new_row)

with open(output_file, 'w', newline='', encoding='utf-8') as f:
    writer = csv.writer(f)
    writer.writerows(rows)

print(f"Created {output_file}")
print(f"New headers: {new_headers}")