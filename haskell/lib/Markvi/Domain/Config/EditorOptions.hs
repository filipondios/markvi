module Markvi.Domain.Config.EditorOptions
(EditorOptions(..))
where

{-
The EditorOptions struture represents the editor display settings ([editor] in
config.toml, also changed via :set).

- @number: absolute line numbers (default true [:set nu | :set nonu].
- @relativeNumber: relative line numbers (default false [:set rnu | :set nornu]).
- @scrollOff: lines kept visible around the cursor (default 0 [:set so=N]).
-}

data EditorOptions = EditorOptions
    { number :: Bool
    , relativeNumber :: Bool
    , scrollOff :: Int }
