module Markvi.Domain.Config.Config
(Config(..))
where

import Markvi.Domain.Config.Theme (Theme)
import Markvi.Domain.Config.EditorOptions (EditorOptions)
import Markvi.Domain.Config.LeaderBinding (LeaderBinding)
import Markvi.Domain.Config.VimMapping (VimMapping)
import Markvi.Domain.Config.RenderExtras (RenderExtras)
import Data.Map.Strict (Map)
import Data.Text (Text)

{-
The Config structure represents the full validated configuration.

- @leader: leader key, " " by default or a single symbol.
- @theme: Color theme. See @Theme.
- @font: Optional monospace font stack. "Nothing" uses the bundled Obel Mono.
- @editor: eitor display options. See @EditorOptions.
- @leaderBindings: leader shortcuts. See @LeaderBinding.
- @viewRemap: one-key-to-one-key remapping in the rendered view ([keymap.view]).
- @vimMappings: custom Vim mappings per mode ([keymap.normal|insert|visual]).
  See @VimMapping & @VimContext.
- @render: Markdown rendering toggles. See @RenderExtras.
-}

data Config = Config
    { leader :: Text
    , theme :: Theme
    , font :: Maybe Text
    , editor :: EditorOptions
    , leaderBindings :: [LeaderBinding]
    , viewRemap :: Map Text Text
    , vimMappings :: [VimMapping]
    , render :: RenderExtras }
