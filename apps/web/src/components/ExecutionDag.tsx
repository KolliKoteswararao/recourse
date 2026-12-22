"use client";

import React, { useMemo } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import type { ReadSnapshotRecord, TransactionRecord } from "@/lib/types";
import { LaneBadge, StatusBadge } from "./StatusPill";

interface TxNodeData extends Record<string, unknown> {
  tx: TransactionRecord;
  selected: boolean;
}

function TransactionNode({ data }: NodeProps<Node<TxNodeData>>) {
  const { tx, selected } = data;
  return (
    <div
      className={`min-w-[276px] rounded-[6px] border px-3 py-2 transition-colors ${
        selected
          ? "border-[var(--focus-ring)] bg-[var(--bg-hover)]"
          : "border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
      }`}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!h-1.5 !w-1.5 !border-0 !bg-[var(--border-strong)]"
      />
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
            #{tx.seq_no}
          </span>
          <LaneBadge lane={tx.lane} />
        </div>
        <StatusBadge status={tx.status} />
      </div>
      <div className="mt-1.5 flex items-center justify-between gap-3">
        <span className="font-mono text-[12px] font-medium text-[var(--text-primary)]">
          {tx.tool_name}
        </span>
        <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
          {tx.latency_ms} ms
        </span>
      </div>
      {tx.resource_key && (
        <div className="mt-1 truncate font-mono text-[10px] text-[var(--text-secondary)]">
          {tx.resource_key}
        </div>
      )}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !border-0 !bg-[var(--border-strong)]"
      />
    </div>
  );
}

const nodeTypes = {
  txNode: TransactionNode,
};

interface ExecutionDagProps {
  transactions: TransactionRecord[];
  readSnapshots: ReadSnapshotRecord[];
  selectedTxId: string | null;
  onSelectTx: (txId: string) => void;
}

export function ExecutionDag({
  transactions,
  readSnapshots,
  selectedTxId,
  onSelectTx,
}: ExecutionDagProps) {
  const { nodes, edges } = useMemo(() => {
    const builtNodes: Node<TxNodeData>[] = transactions.map((tx, idx) => ({
      id: tx.id,
      type: "txNode",
      position: {
        x: tx.lane === "L2" ? 360 : tx.lane === "L3" ? 360 : 40,
        y: idx * 116 + 24,
      },
      data: {
        tx,
        selected: tx.id === selectedTxId,
      },
    }));

    const builtEdges: Edge[] = [];
    for (let i = 1; i < transactions.length; i++) {
      const prev = transactions[i - 1];
      const curr = transactions[i];
      builtEdges.push({
        id: `seq-${prev.id}-${curr.id}`,
        source: prev.id,
        target: curr.id,
        style: {
          stroke:
            curr.lane === "L3"
              ? "#EF4444"
              : curr.lane === "L2"
              ? "#F59E0B"
              : "rgba(161, 161, 170, 0.45)",
          strokeWidth: 1.25,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color:
            curr.lane === "L3"
              ? "#EF4444"
              : curr.lane === "L2"
              ? "#F59E0B"
              : "#71717A",
        },
      });
    }

    // Add read-snapshot dependency edges (L0 read -> L1 write on same resource_key)
    const snapKeys = new Set(readSnapshots.map((s) => s.resource_key));
    for (const writeTx of transactions) {
      if (
        writeTx.lane === "L1" &&
        writeTx.resource_key &&
        snapKeys.has(writeTx.resource_key)
      ) {
        const readTx = transactions.find(
          (t) =>
            t.seq_no < writeTx.seq_no &&
            t.lane === "L0" &&
            t.resource_key === writeTx.resource_key
        );
        if (readTx && readTx.seq_no + 1 !== writeTx.seq_no) {
          builtEdges.push({
            id: `snap-${readTx.id}-${writeTx.id}`,
            source: readTx.id,
            target: writeTx.id,
            label: "ETag snapshot",
            labelStyle: { fontSize: 10, fill: "#71717A", fontFamily: "monospace" },
            style: {
              stroke: "#10B981",
              strokeDasharray: "4 3",
              strokeWidth: 1.25,
            },
          });
        }
      }
    }

    // Add reverse LIFO rollback edges between unwound L1 transactions
    const unwound = transactions
      .filter(
        (t) =>
          t.lane === "L1" &&
          (t.status === "ROLLED_BACK" || t.status === "CONFLICT")
      )
      .sort((a, b) => b.seq_no - a.seq_no);
    for (let i = 0; i + 1 < unwound.length; i++) {
      const from = unwound[i];
      const to = unwound[i + 1];
      builtEdges.push({
        id: `lifo-${from.id}-${to.id}`,
        source: from.id,
        target: to.id,
        label: `LIFO #${i + 1}`,
        labelStyle: {
          fontSize: 10,
          fill: to.status === "CONFLICT" ? "#EF4444" : "#10B981",
          fontFamily: "monospace",
        },
        style: {
          stroke: to.status === "CONFLICT" ? "#EF4444" : "#10B981",
          strokeDasharray: "3 3",
          strokeWidth: 1.5,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color: to.status === "CONFLICT" ? "#EF4444" : "#10B981",
        },
      });
    }

    return { nodes: builtNodes, edges: builtEdges };
  }, [transactions, readSnapshots, selectedTxId]);

  return (
    <div className="h-[540px] w-full select-none rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodeClick={(_, node) => onSelectTx(node.id)}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={18}
          size={1}
          color="rgba(113, 113, 122, 0.25)"
        />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
