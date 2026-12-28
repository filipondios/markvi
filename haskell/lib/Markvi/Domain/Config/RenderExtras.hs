module Markvi.Domain.Config.RenderExtras
(RenderExtras(..))
where

{-
The RenderExtras type contains flags that indicate different features that can
be enabled or disabled for the Markdown renderer ([render] in config.toml). All
values are true by default except @remoteimages.

- @footNotes: Enables GFM footnotes ([^1] references and the notes section).
- @alerts: GitHub-style callouts (> [!NOTE], TIP, IMPORTANT, WARNING, CAUTION).
- @frontMatter: YAML front matter at the top of a file is treated as metadata
  and hidden from the rendered view/TOC.
- @remoteImages: allows loading images/media from other sites. False by default
  blocks them for safety.
-}

data RenderExtras = RenderExtras
    { footNotes :: Bool
    , alerts :: Bool
    , frontMatter :: Bool
    , remoteImages :: Bool }
