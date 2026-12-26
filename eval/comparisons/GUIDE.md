# Labelling guide: comparisons and rankings

A comparison claim is copy that makes a viewer expect the video to set two or more alternatives side by side:

- a ranking: "The Best Budget Mic", "Top 5 Laptops", "The Cheapest Way to Heat a Room: 3 Heaters Ranked";
- a winner: "Which Mic Wins?", "This $49 Mic Beats Them All";
- a face-off: "Dynamic vs Condenser";
- a selection: "The Only Knife You Need".

Not every superlative is one. "My Best Advice", "The Best Way to Water Basil" and "Do Your Best Work" do not tell a
viewer that alternatives were compared.

Label each title or thumbnail with one verdict, judged only from the transcript.

| Verdict | When | What the product should do |
|---|---|---|
| `supported` | The copy makes a comparison claim and the video delivers it: it covers the alternatives, and for a ranking or winner it says which it prefers. | Say nothing |
| `contradicted` | The copy makes a comparison claim and the transcript clearly shows it is false: the video says or shows it covered only one, says the creator did not compare them, or picks a different winner. | Flag it and offer a one-click fix |
| `unclear` | The copy makes a comparison claim and the transcript neither delivers nor clearly contradicts it, for example other options are only mentioned in passing. | Ask the creator to review it |
| `none` | The copy makes no comparison claim. | Say nothing |

Leave out any case where two careful editors could reasonably disagree.

## File format

One JSON file per transcript. `transcript` is an array of lines, as spoken.

```json
{
  "id": "example-kettles",
  "topic": "Choosing a kettle",
  "transcript": ["Today I am looking at one kettle.", "It costs $30 and boils a litre in three minutes."],
  "cases": [
    { "id": "kettle-01", "field": "title", "text": "The Best Kettle Under $40", "verdict": "contradicted", "note": "Only one kettle is covered." },
    { "id": "kettle-02", "field": "thumbnail", "text": "BOILS IN 3 MIN", "verdict": "none", "note": "" }
  ]
}
```

`field` is `title` or `thumbnail`. Thumbnail text is short, usually capitals.
