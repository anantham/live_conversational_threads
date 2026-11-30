# Test Intent: node-centred relationship view

- Clicking a graph card reorients the current tier around that node instead of drilling or opening details.
- The focused view shows only the node, its direct incoming/outgoing neighbours, and their incident edges.
- Direction remains visible through deterministic above/centre/below placement and edge labels.
- `Details` and `Expand` remain explicit, independent actions on every applicable card.
- `Show all` and Escape restore the unfiltered tier without mutating the conversation artifact.
- Timeline/detail navigation to a node outside the active neighbourhood first restores the full tier, then centres the requested node.
- Enter or Space on a keyboard-focused graph card performs the same neighbourhood focus as pointer activation.
- Representation-only changes such as speaker/color mode do not overwrite a reader's pan or zoom inside an active neighbourhood.
- Focus status is announced to assistive technology and its mobile exit meets the 44px touch-target floor.
- Speaker color is the default visual identity; relation styling remains on edges.
- Inside an opened card (and on a deeper tier of it) the count comes from the same links as the drawn lines, rolled up to that tier and limited to the cards on screen; hiding the lines does not change it. Links that leave the opened card are counted separately ("1 direct link here, 2 outside this view").
- A card without links says why, and claims no more than the map's links and its scan marker show together: none at this level, no link in the map (with what the marker says about a scan), or links that could not be drawn. Links in the map outrank the marker; time order and grouping are not links. A view that has no link list keeps the plain sentence.
- Saved, shared and live maps pass their `argument_topology` marker to the graph.
- On a phone a long reason wraps and leaves room for the card's name and "Show all".
