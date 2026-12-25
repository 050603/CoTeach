'use client';

import { useMemo, type CSSProperties } from 'react';
import { normalizeElement, type PPTTableElement, type TableCellBorder } from '@openmaic/dsl';
import { getTableSubThemeColor } from '../../utils/element';
import { getTextStyle } from './tableUtils';

function cellBorderCss(b?: TableCellBorder): string | undefined {
  if (!b || b.width <= 0) return undefined;
  const style = b.style === 'dashed' || b.style === 'dotted' ? b.style : 'solid';
  return `${b.width}px ${style} ${b.color}`;
}

interface StaticTableProps {
  elementInfo: PPTTableElement;
}

export function StaticTable({ elementInfo }: StaticTableProps) {
  // An old thumbnail can bypass generation-time validation. Isolate an
  // unrenderable table without mutating its saved cells or its siblings.
  let table;
  try {
    table = normalizeElement(elementInfo);
  } catch {
    return null;
  }
  return table.type === 'table' ? <ValidTable elementInfo={table} /> : null;
}

function ValidTable({ elementInfo }: StaticTableProps) {
  const { width, data, colWidths, cellMinHeight, rowHeights, outline, theme } = elementInfo;

  const [subThemeDark, subThemeLight] = useMemo(() => {
    if (!theme) return ['', ''];
    return getTableSubThemeColor(theme.color);
  }, [theme]);

  const borderStyle = useMemo(() => {
    if (!outline) return 'none';
    const w = outline.width ?? 1;
    const c = outline.color ?? '#000';
    const s = outline.style === 'dashed' ? 'dashed' : 'solid';
    return `${w}px ${s} ${c}`;
  }, [outline]);

  const getCellBg = (
    rowIdx: number,
    colIdx: number,
    cellBackcolor?: string,
  ): string | undefined => {
    if (cellBackcolor) return cellBackcolor;
    if (!theme) return undefined;

    const rowCount = data.length;
    const colCount = data[0]?.length ?? 0;

    if (theme.rowHeader && rowIdx === 0) return theme.color;
    if (theme.rowFooter && rowIdx === rowCount - 1) return theme.color;
    if (theme.colHeader && colIdx === 0) return subThemeDark;
    if (theme.colFooter && colIdx === colCount - 1) return subThemeDark;

    const effectiveRow = theme.rowHeader ? rowIdx - 1 : rowIdx;
    if (effectiveRow >= 0 && effectiveRow % 2 === 0) return subThemeLight;

    return undefined;
  };

  const getHeaderTextColor = (rowIdx: number): string | undefined => {
    if (!theme) return undefined;
    const rowCount = data.length;
    if (theme.rowHeader && rowIdx === 0) return '#fff';
    if (theme.rowFooter && rowIdx === rowCount - 1) return '#fff';
    return undefined;
  };

  if (elementInfo.layoutVersion === 'measured-native-table-v1') {
    const occupied = new Set<string>();
    return <table className="slide-renderer-prose" style={{ width: '100%', height: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
      <colgroup>{colWidths.map((fraction, index) => <col key={index} style={{ width: `${fraction * width}px` }} />)}</colgroup>
      <tbody>{data.map((cells, row) => {
        let column = 0;
        return <tr key={row} data-slide-row-index={row} style={{ height: `${rowHeights?.[row] ?? cellMinHeight}px` }}>
          {cells.flatMap((cell, index) => {
            const colspan = Math.max(1, cell.colspan ?? 1), rowspan = Math.max(1, cell.rowspan ?? 1);
            if (cells.length === colWidths.length && occupied.has(`${row}:${index}`)
              && colspan === 1 && rowspan === 1 && !cell.text?.trim()) return [];
            while (occupied.has(`${row}:${column}`)) column += 1;
            const anchor = column;
            // Only grid positions that exist can be continuation placeholders.
            for (let r = row; r < Math.min(data.length, row + rowspan); r++) {
              for (let c = column; c < Math.min(colWidths.length, column + colspan); c++) occupied.add(`${r}:${c}`);
            }
            column += colspan;
            return [<td key={cell.id} data-slide-cell-id={cell.id} colSpan={colspan > 1 ? colspan : undefined}
              rowSpan={rowspan > 1 ? rowspan : undefined} style={{ border: borderStyle,
                padding: cell.padding ?? '1px 5px', verticalAlign: cell.vAlign ?? 'middle', wordBreak: 'break-word',
                lineHeight: 1.55, fontFamily: cell.style?.fontname ?? 'Noto Sans SC', fontSize: cell.style?.fontsize ?? '16px',
                backgroundColor: getCellBg(row, anchor, cell.style?.backcolor), color: getHeaderTextColor(row),
                ...getTextStyle(cell.style) }} dangerouslySetInnerHTML={{ __html: cell.text ?? '' }} />];
          })}
        </tr>;
      })}</tbody>
    </table>;
  }

  return (
    <table
      className="slide-renderer-prose"
      style={{
        width: '100%',
        borderCollapse: 'collapse',
        tableLayout: 'fixed',
      }}
    >
      <colgroup>
        {colWidths.map((w, i) => (
          <col key={i} style={{ width: `${w * width}px` }} />
        ))}
      </colgroup>
      <tbody>
        {data.map((row, rowIdx) => (
          <tr
            key={rowIdx}
            data-slide-row-index={rowIdx}
            style={{ height: `${rowHeights?.[rowIdx] ?? cellMinHeight}px` }}
          >
            {row.map((cell, colIdx) => {
              // parser side (transformParsedToSlides) 已经把 hMerge/vMerge
              // continuation 单元格剔除了，data[r] 只剩 top-left cells；浏览器
              // 的 HTML table layout 通过 td.colSpan/rowSpan 自动算正确位置，
              // 不需要再手动算 hiddenCells（旧实现用 data-index 比对 grid-coord
              // key，混了两种坐标系，把 colspan 跨过的 grid-coord 等于另一格
              // 的 data-index 时会误隐藏，slide 26 表头 "权重"/"好" 就是中招）。
              const bgColor = getCellBg(rowIdx, colIdx, cell.style?.backcolor);
              const headerColor = getHeaderTextColor(rowIdx);
              const textStyle = getTextStyle(cell.style);

              if (headerColor && !cell.style?.color) {
                textStyle.color = headerColor;
              }

              // 单元格自带逐边描边时按边渲染（未定义的边不画）；否则回退到
              // 表级 outline 套四边的旧行为，保留真·网格表格的表现。
              const cellBorders = cell.borders;
              const borderCss: CSSProperties =
                cellBorders &&
                (cellBorders.top || cellBorders.bottom || cellBorders.left || cellBorders.right)
                  ? {
                      borderTop: cellBorderCss(cellBorders.top) ?? 'none',
                      borderBottom: cellBorderCss(cellBorders.bottom) ?? 'none',
                      borderLeft: cellBorderCss(cellBorders.left) ?? 'none',
                      borderRight: cellBorderCss(cellBorders.right) ?? 'none',
                    }
                  : { border: borderStyle };

              return (
                <td
                  key={cell.id}
                  data-slide-cell-id={cell.id}
                  colSpan={cell.colspan > 1 ? cell.colspan : undefined}
                  rowSpan={cell.rowspan > 1 ? cell.rowspan : undefined}
                  style={{
                    ...borderCss,
                    backgroundColor: bgColor,
                    ...textStyle,
                  }}
                >
                  <div
                    className="slide-renderer-cell-text"
                    style={{
                      minHeight: `${(rowHeights?.[rowIdx] ?? cellMinHeight) - 4}px`,
                      padding: cell.padding,
                      display: 'flex',
                      flexDirection: 'column',
                      lineHeight: 1,
                      justifyContent:
                        cell.vAlign === 'top'
                          ? 'flex-start'
                          : cell.vAlign === 'bottom'
                            ? 'flex-end'
                            : cell.vAlign === 'middle'
                              ? 'center'
                              : undefined,
                    }}
                    // cell.text is already final HTML (transformParsedToSlides
                    // escapes text + converts \n/spaces and keeps <p> positioning
                    // styles). Do NOT run formatText here — its space→&nbsp;
                    // replacement corrupts style attributes like
                    // `margin-left: calc(42px + 0.25em)` → the title indent is
                    // lost and collides with the cell's left icon (slide 5).
                    dangerouslySetInnerHTML={{ __html: cell.text ?? '' }}
                  />
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
