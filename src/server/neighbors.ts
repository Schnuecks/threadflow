// Neighbor tables as read from the devices themselves. The Matter server hands out a copy of its own
// with every node, but does not renew it when a table is read: it can be days old and name children
// that have long moved to another router.

import { isDeepStrictEqual } from "node:util";
import { ATTR_NEIGHBORS, type MatterNode } from "./topology.ts";

export class NeighborTables {
  /** Tables read from the device, or reported by it, since the start */
  private current = new Map<number, unknown[]>();
  /** The Matter server's copy as last seen, to notice when it gets a new one */
  private served = new Map<number, unknown>();

  /** Nodes whose table came from the device and not from the Matter server's copy */
  get known(): ReadonlySet<number> {
    return new Set(this.current.keys());
  }

  /** The device was asked for its table */
  read(node: MatterNode, table: unknown[]) {
    this.current.set(node.node_id, table);
    node.attributes[ATTR_NEIGHBORS] = table;
  }

  /** The Matter server reports a change, so its copy is new as well */
  reported(nodeId: number, table: unknown) {
    this.served.set(nodeId, table);
    if (Array.isArray(table)) this.current.set(nodeId, table);
  }

  /** All nodes after connecting. How old the copies are is unknown: tables read before stay */
  connected(nodes: MatterNode[]) {
    this.served.clear();
    for (const n of nodes) {
      this.served.set(n.node_id, n.attributes[ATTR_NEIGHBORS]);
      this.restore(n);
    }
  }

  /** One node was sent again: only a copy that differs from the last one is news */
  updated(node: MatterNode) {
    const copy = node.attributes[ATTR_NEIGHBORS];
    if (this.served.has(node.node_id) && !isDeepStrictEqual(copy, this.served.get(node.node_id))) this.reported(node.node_id, copy);
    else this.served.set(node.node_id, copy);
    this.restore(node);
  }

  removed(nodeId: number) {
    this.current.delete(nodeId);
    this.served.delete(nodeId);
  }

  private restore(node: MatterNode) {
    const table = this.current.get(node.node_id);
    if (table) node.attributes[ATTR_NEIGHBORS] = table;
  }
}
