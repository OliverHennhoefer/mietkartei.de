(declare-const prior Int)
(declare-const scheduled Int)
(push 1)
(assert (and (valid prior scheduled) (> prior 0) (> scheduled 0) (< scheduled amount)))
(check-sat) ; example: sat
(pop 1)

(define-fun extra () Int (- designated before))
(define-fun candidate () Int (ite (< extra 0) 0 (ite (> extra amount) amount extra)))
(push 1)
(assert (not (valid (- designated candidate) candidate)))
(check-sat) ; existence: unsat
(pop 1)

(declare-const prior2 Int)
(declare-const scheduled2 Int)
(push 1)
(assert (and (valid prior scheduled) (valid prior2 scheduled2)))
(assert (or (distinct prior prior2) (distinct scheduled scheduled2)))
(check-sat) ; uniqueness: unsat
(pop 1)

; Keeping even a new designated payment on the old share can release FIFO
; money to a later rent while a rate remains open.
(push 1)
(assert (< before designated))
(assert (<= designated (- charge amount)))
(assert (not (valid designated 0)))
(check-sat) ; negative control: sat
(pop 1)
