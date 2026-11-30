/**
 * SlotsFieldMobile——手機任務詳情（`MobileDetailHost` 的 `LineFieldRows`）與路線圖詳情的「其他場次」一列
 * （時刻表⑦ 契約 §4 入口①；v1.41 回饋 4 擴展至車票／列車／車廂並支援無時刻純日期場次）。
 *
 *   dl.ns-tt-tplans-m > dt「其他場次」＋dd > SlotsBody
 */
import type { NodeRow } from "../../../domain/node";
import { SLOTS_TEXT, SlotsBody } from "./SlotsField";
import "./slots.css";

export function SlotsFieldMobile({ node }: { node: NodeRow }) {
  return (
    <dl className="ns-tt-tplans-m">
      <dt>{SLOTS_TEXT.label}</dt>
      <dd>
        <SlotsBody node={node} />
      </dd>
    </dl>
  );
}
