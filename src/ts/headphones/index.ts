const ready = require('../_modules/document-ready.ts');

/** Reports whether a row's filter list contains the selected value; `*` matches every row. */
function matchesFilter(row: HTMLElement, value: string): boolean {
  if (value === '*') return true;
  return (row.dataset.filters || '').includes(value);
}

ready.document(() => {
  const filters = Array.from(document.querySelectorAll<HTMLSelectElement>('form.table select'));
  const rows = Array.from(document.querySelectorAll<HTMLElement>('.row[data-filters]'));

  /** Shows only the rows that match every selected filter. */
  function updateRows(): void {
    rows.forEach((row) => {
      if (filters.every((filter) => matchesFilter(row, filter.value))) {
        row.style.display = '';
      } else {
        row.style.display = 'none';
      }
    });
  }

  filters.forEach((filter) => filter.addEventListener('change', updateRows));
});
