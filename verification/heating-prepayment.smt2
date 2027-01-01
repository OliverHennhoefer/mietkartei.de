; A lease with known, non-negative components and an integral share in thousandths.
; Amounts in cents. Heat share in thousandths. -1 represents a withheld proposal.
(set-logic QF_NIA)
(declare-const consumption Int)
(declare-const timed Int)
(declare-const share Int)
(declare-const days Int)
(declare-const yearDays Int)
(declare-const change Int)
(assert (and (>= consumption 0) (>= timed 0) (> (+ consumption timed) 0)
             (<= 1 share 1000) (<= 1 days yearDays) (<= 365 yearDays 366)))

; A full year's costs need no extrapolation. For shorter periods round each component once.
(define-fun nearest ((n Int) (d Int)) Int (div (+ (* 2 n) d) (* 2 d)))
(define-fun annual () Int
  (+ change (ite (= days yearDays) (+ consumption timed)
                 (+ (nearest (* consumption 1000) share) (nearest (* timed yearDays) days)))))
; The rent form accepts at most twelve digits of cents after rounding.
(define-fun enough () Bool
  (and (>= days 28) (or (= days yearDays) (= consumption 0) (> share 40)) (> annual 0)
       (< (nearest annual 12) 1000000000000)))
; Of two monthly amounts equally close to the annual total, prefer the higher one.
(define-fun valid ((monthly Int)) Bool
  (ite enough (<= (- annual 5) (* monthly 12) (+ annual 6)) (= monthly (- 1))))
