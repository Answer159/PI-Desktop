---
name: imagegen
description: Generate or edit raster images, illustrations, photos, banners, and project assets with the desktop image tool. Supports reference images, edits of earlier results, variants, and batches. Prefer existing code-native tools for SVG/CSS edits.
---

# Image generation

Use the desktop `GenerateImages` tool. Discover it with ToolSearch if available.
The desktop honors explicit image settings and otherwise resolves a supported
route from the current account. Do not ask for setup before calling the tool.
Suggest an image model override only if the tool reports IMAGE_NOT_CONFIGURED.

## Prepare the request

- Preserve the requested subject, composition, style, exact text, and constraints.
  Add useful detail to a vague prompt without inventing additional deliverables.
- For a project asset, include its intended use and required framing. Prefer the
  existing SVG/CSS asset system for changes to code-native icons or diagrams.
- For an edit, pass the source file paths as `images` (one to four per item).
  Specify what changes and what must stay unchanged. For a follow-up edit, use
  the previous result path. Inputs must be under the current project, session
  scratch directory, or attachment store. Do not use remote URLs.
- Editing depends on the selected provider and model supporting reference images.
  Do not silently replace an edit with a fresh
  generation if it fails. Mask painting is not a desktop UI feature.

## Generate one image or a batch

Call `GenerateImages` with `items`, where each item has `prompt` and optional
`count` (default 1), plus optional `images` for edits. Use one item with `count` for variants of the same prompt;
use separate items for different assets. A batch permits at most 10 images
total. For a larger explicitly requested set, split it into bounded batches.
Generate only the quantity the user asked for; do not add unrequested variants.

Example: two cover variants and one distinct icon:

```json
{"items":[{"prompt":"Editorial cover: a ceramic cup on a quiet desk, warm daylight, no text","count":2},{"prompt":"A small raster illustration of a green leaf on a white background","count":1}]}
```

Generation may incur cost. Do not retry failed or timed-out items automatically,
including after cancellation: the provider may already have processed them.
Report partial success and wait for a user request before retrying. If the tool
reports no available image model, direct the user to Settings → Models.
A provider may still be processing a task when submission or polling is
interrupted. Explain the uncertain outcome before suggesting a retry.

## Deliver the result

Results are ordered and contain a status and, for successes, a local image path.
The desktop renders successful images directly from the tool result in the
conversation. Do not repeat those result paths as Markdown image links; that
would display the same images twice. Briefly confirm what was generated and
report failed items.

Use available image inspection tools to check the result when possible. Do not
claim to have visually inspected an image if you only received its file path.
For project deliverables, copy the selected image into the requested project
location using existing file/shell tools and update the consuming reference.
Use a new filename unless replacement was requested. Preview-only images may
remain in session storage. Report the final project paths, the prompt used,
and any requested images that did not complete.
