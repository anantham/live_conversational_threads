# The lens pass reads the map's own passages

- The lens pass in the map viewer (cruxes, claims, normative assumptions) sends the map's passages one for one,
  in order, whatever their speakers are called. The reply cites passages by number, so two neighbours sent as one
  would attach every later finding to the wrong words, and the wrong link would be saved with the map.
- That holds when neighbours were given the same name (what someone does who was split into many speakers), when
  they share an id, when nobody is named, and when a passage is empty.
- Speaker names and ids are not sent. The pass does not use them: the model is given each passage's number and words.
- The map's passage ids can be anything. They are turned into the request's numbers for the nodes that are offered,
  and back for the findings. If the passages cannot be matched one for one, nothing is sent.
- A finding is checked by its words: the passage it was found in is the passage it shows.
